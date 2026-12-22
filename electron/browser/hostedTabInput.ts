import type { WebContents } from 'electron';

/**
 * Keyboard, text and focus handling for agent input in `<webview>` tabs.
 *
 * A webview shares one focus with the app window around it. Key and text
 * commands on the tab's main CDP session follow that shared focus, so while the
 * user is typing in the app they land in the app instead of the page (focus
 * emulation does not change this). The helpers here address the page directly.
 */

/** CDP frame id -> session id of each cross-origin iframe running in its own process. */
export type FrameSessions = Map<string, string>;

interface FocusedFrame {
  /** Set when focus is inside an out-of-process iframe. */
  sessionId?: string;
  contextId: number;
}

interface FrameTree {
  frame: { id: string };
  childFrames?: FrameTree[];
}

const ISOLATED_WORLD_NAME = 'spacron-agent-input';
const HOST_WORLD_ID = 1733;
const KEY_SETTLE_MS = 300;
const HOST_FOCUS_TIMEOUT_MS = 250;
const MAX_FRAME_DEPTH = 10;

/** Resolves when `work` settles or `ms` elapses, whichever is first; never rejects. */
async function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function frameIds(tree: FrameTree, into = new Set<string>()): Set<string> {
  into.add(tree.frame.id);
  for (const child of tree.childFrames ?? []) frameIds(child, into);
  return into;
}

/** Follow the page's focus down through iframes to the frame that will receive input. */
async function findFocusedFrame(wc: WebContents, frameSessions: FrameSessions): Promise<FocusedFrame> {
  let sessionId: string | undefined;
  const send = (method: string, params: Record<string, unknown> = {}) => wc.debugger.sendCommand(method, params, sessionId);
  const localTree = async () => ((await send('Page.getFrameTree')) as { frameTree: FrameTree }).frameTree;

  let tree = await localTree();
  let frameId = tree.frame.id;
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
    const { executionContextId: contextId } = await send('Page.createIsolatedWorld', {
      frameId,
      worldName: ISOLATED_WORLD_NAME,
    }) as { executionContextId: number };
    const focused = await send('Runtime.evaluate', {
      contextId,
      expression: `(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el && /^I?FRAME$/.test(el.tagName) ? el : null;
      })()`,
    }) as { result?: { objectId?: string } };
    const objectId = focused.result?.objectId;
    if (!objectId) return { sessionId, contextId };

    const { node } = await send('DOM.describeNode', { objectId }) as { node: { frameId?: string } };
    const childId = node.frameId;
    const childSession = childId ? frameSessions.get(childId) : undefined;
    if (childId && childSession) {
      sessionId = childSession;
      tree = await localTree();
      frameId = tree.frame.id;
    } else if (childId && frameIds(tree).has(childId)) {
      frameId = childId;
    } else {
      // webContents.insertText crashes the page when focus is in a frame that
      // lives in another process, so never guess here.
      break;
    }
  }
  throw new Error('Could not reach the embedded frame that has focus in this tab; click the field again. Nothing was typed.');
}

/** Insert text into the page's focused field without using the app window's focus. */
export async function insertHostedText(wc: WebContents, frameSessions: FrameSessions, text: string): Promise<void> {
  if (!text) return;
  const { sessionId } = await findFocusedFrame(wc, frameSessions);
  if (sessionId) await wc.debugger.sendCommand('Input.insertText', { text }, sessionId);
  else await wc.insertText(text);
}

const ELECTRON_KEY_CODES: Record<string, string> = {
  ArrowLeft: 'Left',
  ArrowUp: 'Up',
  ArrowRight: 'Right',
  ArrowDown: 'Down',
  ' ': 'Space',
};

const KEY_CHARS: Record<string, string> = { Enter: '\r', Space: ' ' };

/**
 * Press and release one key in the page without using the app window's focus.
 * `sendToFrame` dispatches the same key over CDP; it is used only for
 * out-of-process iframes, which webContents.sendInputEvent cannot reach.
 */
export async function pressHostedKey(
  wc: WebContents,
  frameSessions: FrameSessions,
  key: string,
  sendToFrame: (sessionId: string) => Promise<void>,
  modifiers: Array<'control' | 'meta'> = [],
): Promise<void> {
  const { sessionId, contextId } = await findFocusedFrame(wc, frameSessions);
  if (sessionId) {
    await sendToFrame(sessionId);
    return;
  }
  // Keys and inserted text reach the page by different routes. Wait until the
  // page has seen this key so text sent next cannot overtake it.
  const evaluate = (expression: string, awaitPromise: boolean) =>
    wc.debugger.sendCommand('Runtime.evaluate', { contextId, expression, awaitPromise });
  await settleWithin(evaluate(
    `void (globalThis.keySeen = new Promise((resolve) => addEventListener('keyup', () => resolve(), { capture: true, once: true })))`,
    false,
  ), KEY_SETTLE_MS);

  const keyCode = ELECTRON_KEY_CODES[key] ?? key;
  const char = KEY_CHARS[keyCode] ?? (key.length === 1 ? key : undefined);
  // Electron reads "B" as the B key, which the page sees as "b" without Shift.
  const held: Array<'control' | 'meta' | 'shift'> = !modifiers.length && /^[A-Z]$/.test(key) ? ['shift'] : modifiers;
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: held });
  if (char && !modifiers.length) wc.sendInputEvent({ type: 'char', keyCode: char, modifiers: held });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers: held });

  await settleWithin(evaluate('globalThis.keySeen', true), KEY_SETTLE_MS);
}

/**
 * Run a mouse press in the page and hand focus straight back to whatever the
 * user was typing in. A press moves the window's focus into the webview, which
 * would send the user's next keystrokes to the agent's page. If the user was
 * already working inside the page, focus stays there.
 */
export async function pressKeepingAppFocus(wc: WebContents, press: () => Promise<unknown>): Promise<void> {
  const host = wc.hostWebContents;
  const inHost = async (code: string) => {
    if (!host || host.isDestroyed()) return;
    await host.executeJavaScriptInIsolatedWorld(HOST_WORLD_ID, [{ code }]);
  };
  // The saved element outlives a single press for a moment so two agents
  // clicking at the same time cannot make each other forget it.
  await settleWithin(inHost(`(() => {
    const el = document.activeElement;
    const saved = globalThis.appFocus;
    if (el && el !== document.body && el.tagName !== 'WEBVIEW') globalThis.appFocus = { el, at: Date.now() };
    else if (saved && Date.now() - saved.at > 300) globalThis.appFocus = undefined;
  })()`), HOST_FOCUS_TIMEOUT_MS);
  try {
    await press();
  } finally {
    await settleWithin(inHost(`(() => {
      const el = globalThis.appFocus?.el;
      if (el?.isConnected && document.activeElement?.tagName === 'WEBVIEW') el.focus({ preventScroll: true });
    })()`), HOST_FOCUS_TIMEOUT_MS);
  }
}
