import { describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { insertHostedText, pressHostedKey, pressKeepingAppFocus } from './hostedTabInput';

/** A guest whose focus is in the page itself, or in the embedded frame `focusedFrame`. */
function guest(focusedFrame?: string) {
  const sendCommand = vi.fn(async (method: string, params?: { contextId?: number }, sessionId?: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: sessionId ? focusedFrame : 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: sessionId ? 2 : 1 };
    if (method === 'Runtime.evaluate') {
      return { result: focusedFrame && params?.contextId === 1 ? { objectId: 'iframe' } : {} };
    }
    if (method === 'DOM.describeNode') return { node: { frameId: focusedFrame } };
    return {};
  });
  const wc = {
    debugger: { sendCommand },
    insertText: vi.fn(async () => {}),
    sendInputEvent: vi.fn(),
  };
  const inputCommands = () => sendCommand.mock.calls.filter(([method]) => method.startsWith('Input.'));
  return { wc, contents: wc as unknown as WebContents, inputCommands };
}

describe('typing in a hosted tab', () => {
  it('never uses the tab-level CDP input, which lands in whatever the app has focused', async () => {
    const { wc, contents, inputCommands } = guest();
    const sendToFrame = vi.fn();
    await insertHostedText(contents, new Map(), 'hello');
    await pressHostedKey(contents, new Map(), 'Enter', sendToFrame);
    expect(wc.insertText).toHaveBeenCalledWith('hello');
    expect(wc.sendInputEvent.mock.calls.map(([event]) => event.type)).toEqual(['keyDown', 'char', 'keyUp']);
    expect(sendToFrame).not.toHaveBeenCalled();
    expect(inputCommands()).toEqual([]);
  });

  it('sends no character for a shortcut', async () => {
    const { wc, contents } = guest();
    await pressHostedKey(contents, new Map(), 'a', vi.fn(), ['control']);
    expect(wc.sendInputEvent.mock.calls.map(([event]) => event.type)).toEqual(['keyDown', 'keyUp']);
  });

  it('holds Shift for a capital letter so the page sees the right key', async () => {
    const { wc, contents } = guest();
    await pressHostedKey(contents, new Map(), 'B', vi.fn());
    expect(wc.sendInputEvent.mock.calls.map(([event]) => event.modifiers)).toEqual([['shift'], ['shift'], ['shift']]);
  });

  it('types into a focused cross-origin frame through its own session', async () => {
    const { wc, contents, inputCommands } = guest('embed');
    const sessions = new Map([['embed', 'child']]);
    const sendToFrame = vi.fn(async () => {});
    await insertHostedText(contents, sessions, 'hello');
    await pressHostedKey(contents, sessions, 'Enter', sendToFrame);
    expect(inputCommands()).toEqual([['Input.insertText', { text: 'hello' }, 'child']]);
    expect(sendToFrame).toHaveBeenCalledWith('child');
    // wc.insertText crashes the page when focus is in a cross-origin frame.
    expect(wc.insertText).not.toHaveBeenCalled();
    expect(wc.sendInputEvent).not.toHaveBeenCalled();
  });

  it('types nothing when the focused frame cannot be reached', async () => {
    const { wc, contents, inputCommands } = guest('embed');
    await expect(insertHostedText(contents, new Map(), 'hello')).rejects.toThrow('Nothing was typed');
    expect(wc.insertText).not.toHaveBeenCalled();
    expect(inputCommands()).toEqual([]);
  });
});

describe('pressing the mouse in a hosted tab', () => {
  it('saves the app focus before the press and restores it after', async () => {
    const order: string[] = [];
    const host = { isDestroyed: () => false, executeJavaScriptInIsolatedWorld: vi.fn(async () => { order.push('host'); }) };
    await pressKeepingAppFocus({ hostWebContents: host } as unknown as WebContents, async () => { order.push('press'); });
    expect(order).toEqual(['host', 'press', 'host']);
  });

  it('still presses when the app page is missing or fails', async () => {
    const press = vi.fn(async () => {});
    const host = { isDestroyed: () => false, executeJavaScriptInIsolatedWorld: vi.fn().mockRejectedValue(new Error('gone')) };
    await pressKeepingAppFocus({} as unknown as WebContents, press);
    await pressKeepingAppFocus({ hostWebContents: host } as unknown as WebContents, press);
    expect(press).toHaveBeenCalledTimes(2);
  });
});
