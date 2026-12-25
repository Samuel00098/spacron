import { beforeEach, expect, it, vi } from 'vitest';
import type { PillState } from './agent-pill';

const m = vi.hoisted(() => ({
  voice: {} as Record<string, (...args: any[]) => void>,
  session: { isSupported: () => true, start: vi.fn(async () => {}), stop: vi.fn(), setConversationMode: vi.fn() },
  shown: [] as unknown[], press: (_id: string, _text?: string) => {}, redraw: () => {},
  chat: null as any, start: vi.fn(), answer: vi.fn(async (..._args: unknown[]) => {}), interrupt: vi.fn(async (..._args: unknown[]) => {}),
  grant: vi.fn(), revokeGrant: vi.fn(async () => {}), exportHandover: vi.fn(async () => null), open: vi.fn(), record: vi.fn(), toast: vi.fn(), focus: vi.fn(), settings: vi.fn(), reveal: vi.fn(), update: vi.fn(),
  keep: vi.fn(), stopAgent: vi.fn(), access: 'ask', skipConfirm: false,
}));
vi.mock('$lib/platform/bridge', () => ({ getElectronBridge: () => bridge }));
vi.mock('$lib/stores/settings', async () => ({ computerUse: (await import('$lib/stores/storeCompat')).writable(true), computerUseFullAccess: (await import('$lib/stores/storeCompat')).writable(false) }));
vi.mock('$lib/stores/computerUse', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { desktopGrantQueue: writable([]), desktopStopCounter: writable(0), answerDesktopGrant: m.grant, revokeDesktopGrant: m.revokeGrant };
});
const invoke = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ text: '' })));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/stores/mcpBridge', () => ({ chatIdentityId: (pane: number) => 1000 - pane }));
vi.mock('$lib/stores/chatNavigation', () => ({ showStandaloneStructuredChat: m.open }));
vi.mock('$lib/stores/zustand/layout', () => ({ useLayoutStore: { getState: () => ({ openSettings: m.settings }) } }));
vi.mock('$lib/stores/notification', () => ({ showToast: m.toast }));
vi.mock('$lib/stores/voiceHistory', () => ({ recordTranscription: m.record }));
vi.mock('$lib/services/dictation-context', () => ({ correctDictation: (text: string) => text }));
vi.mock('$lib/services/voice-input', () => ({
  createVoiceInputSession: (callbacks: typeof m.voice) => { m.voice = callbacks; return m.session; },
}));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({ STRUCTURED_AGENT_DEFS: [{ agent: 'claude', name: 'Claude Code' }] }));
vi.mock('$lib/services/structured-chat/registry', () => ({
  getStructuredChat: () => m.chat, answerStructuredChatApproval: m.answer, interruptStructuredChat: m.interrupt,
  subscribeStructuredChat: (_agent: string, listener: () => void) => { m.redraw = listener; return () => {}; },
}));
vi.mock('$lib/services/structured-chat/session-store', async () => ({
  structuredSessions: (await import('$lib/stores/storeCompat')).writable({ r1: { provider: 'claude', fromPill: true } }),
  revealPillChat: m.reveal,
  exportStructuredRecordForHandover: m.exportHandover,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({ virtualPaneForStandaloneRecord: () => -5 }));
vi.mock('./computer-agent-ready', async () => ({
  computerAgentLoading: (await import('$lib/stores/storeCompat')).writable(false),
  keepComputerAgentReady: m.keep, stopChatAgent: m.stopAgent,
}));
vi.mock('$lib/stores/theme', async () => ({ activeTheme: (await import('$lib/stores/storeCompat')).writable(null) }));
vi.mock('$lib/stores/agentAccounts', async () => ({ accountsState: (await import('$lib/stores/storeCompat')).writable({}) }));
vi.mock('./computer-agent', async () => ({
  computerAgentPicks: (await import('$lib/stores/storeCompat')).writable(0),
  getComputerAgentChoice: () => ({ provider: 'claude', model: null, access: m.access, ...(m.skipConfirm ? { skipConfirm: true } : {}) }), startComputerTask: m.start,
}));

const bridge = {
  listen: (_name: string, cb: (event: unknown) => void) => { m.press = (id, text) => cb({ payload: { id, text } }); },
  pill: { update: async (state: unknown) => { m.update(state); m.shown.push(state); return { shortcut: 'Alt+Shift+Space' }; }, level: vi.fn(), focus: m.focus },
  window: { unminimize: vi.fn(async () => {}), show: vi.fn(async () => {}), setFocus: vi.fn(async () => {}) },
};

const { agentPillEnabled, initAgentPill, isDesktopToolApproval, pillAgentState, pillHandlesGrant, progressLabel, recoverDashAfterCrash, runPillTask, screenVoice, toggleAgentPill } = await import('./agent-pill');
(await import('./dash-host-main')).initDashHost();
const { computerUse } = await import('$lib/stores/settings');
const { computerAgentPicks } = await import('./computer-agent');
const { get } = await import('$lib/stores/storeCompat');
const { activeTheme } = await import('$lib/stores/theme');
const { desktopGrantQueue, desktopStopCounter } = await import('$lib/stores/computerUse');
initAgentPill();

const pill = () => m.shown[m.shown.length - 1] as PillState;
const chat = (over: object = {}) => { m.chat = { status: 'working', error: null, items: [], approvals: [], ...over }; m.redraw(); };
const say = (words: string) => { m.voice.onSpeechStart(); m.voice.onResult(words); m.voice.onTurnComplete(); };
const grant = (sessionId: number) => ({
  requestId: 'g1', sessionId, chatId: null, agentName: 'x', kind: 'control' as const, windowTitle: 'YouTube', process: 'chrome.exe', reason: 'search',
});

beforeEach(async () => {
  vi.useFakeTimers();
  m.access = 'ask';
  m.skipConfirm = false;
  // Back to an empty, visible pill.
  desktopGrantQueue.set([]);
  computerUse.set(true);
  screenVoice.set(null);
  m.update.mockImplementation(() => {});
  m.chat = { status: 'ready', error: null, items: [], approvals: [] };
  m.redraw();
  agentPillEnabled.set(true);
  while (pill()?.phase !== 'idle') m.press('close');
  vi.clearAllMocks();
  m.session.stop.mockImplementation(() => m.voice.onEnd());
  m.start.mockImplementation(async (_text: string, _choice: unknown, opts: any) => { opts.onChat(opts.recordId ?? 'r1'); });
});

it('listens, lets the user pause, then gives the agent everything that was said', async () => {
  m.press('talk');
  expect(pill().phase).toBe('listening');
  say('open Chrome');
  // A 3-second thinking pause must not cut the speaker off.
  await vi.advanceTimersByTimeAsync(3_000);
  expect(m.start).not.toHaveBeenCalled();
  // Talking on while those words were written down is not a pause.
  m.voice.onSpeechContinue();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(m.start).not.toHaveBeenCalled();
  say('and search for YouTube');
  await vi.advanceTimersByTimeAsync(3_500);
  expect(m.start).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(600);
  expect(m.start).toHaveBeenCalledTimes(1);
  expect(m.start.mock.calls[0][0]).toBe('open Chrome and search for YouTube');
  expect(m.open).not.toHaveBeenCalled();
});

it('hands off immediately once transcription finishes after the 4-second silence', async () => {
  m.press('talk');
  m.voice.onSpeechStart();
  // Recognizer waited the full silence and began transcribing: agent must not start yet.
  m.voice.onProcessingStart('Transcribing locally…');
  expect(pill().phase).toBe('transcribing');
  expect(m.start).not.toHaveBeenCalled();
  m.voice.onResult('open Chrome and search for YouTube');
  expect(m.start).not.toHaveBeenCalled();
  m.voice.onTurnComplete();
  expect(m.start).toHaveBeenCalledTimes(1);
  expect(m.start.mock.calls[0][0]).toBe('open Chrome and search for YouTube');
});

it('starts the work when the user stops talking in a noisy room, without losing the last words', async () => {
  const sound = async (level: number, ms: number) => {
    for (let at = 0; at < ms; at += 85) { m.voice.onAudioLevel(level * (at % 170 ? 1 : 0.8)); await vi.advanceTimersByTimeAsync(85); }
  };
  m.press('talk');
  // Nobody has said anything yet: a quiet room is not the end of a task.
  await sound(0.01, 5_000);
  expect(m.session.stop).not.toHaveBeenCalled();
  m.voice.onSpeechStart();
  await sound(0.09, 1_000);
  m.voice.onInterim('open Chrome');
  await sound(0.09, 1_000);
  // Being written down while the user goes quiet: wait for it.
  m.voice.onProcessingStart('');
  await sound(0.01, 4_500);
  expect(m.session.stop).not.toHaveBeenCalled();
  // The fan passes for speech when the mic re-arms synchronously, so onTurnComplete
  // stays listening instead of finishing early.
  m.session.start.mockImplementationOnce(async () => {
    m.voice.onStart();
    m.voice.onSpeechContinue();
  });
  m.voice.onResult('open Chrome');
  m.voice.onTurnComplete();
  expect(m.start).not.toHaveBeenCalled();
  m.session.stop.mockImplementation(() => { m.voice.onResult('and play music'); m.voice.onEnd(); });
  await sound(0.01, 170);
  expect(m.start).toHaveBeenCalledTimes(1);
  expect(m.start.mock.calls[0][0]).toBe('open Chrome and play music');
});

it('shows progress, then the reply, and the next thing said continues the same chat', async () => {
  await runPillTask('open Chrome');
  chat({ items: [{ kind: 'user', text: 'x' }, { kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__desktop_type' }] });
  expect(pill()).toMatchObject({ phase: 'working', title: 'Typing', canStop: true, clickThrough: true });
  await expect(runPillTask('another')).rejects.toThrow('still working');
  chat({ status: 'ready', items: [{ kind: 'user', text: 'x' }, { kind: 'assistant', text: 'YouTube is **open**.' }] });
  expect(pill()).toMatchObject({ phase: 'done', title: 'Done', text: 'YouTube is open.' });
  await runPillTask('now close it');
  expect(m.start.mock.calls[1][2].recordId).toBe('r1');
});

it('asks for its own agent only, and sends the answer back', async () => {
  await runPillTask('open Chrome');
  chat();
  desktopGrantQueue.set([grant(7)]);
  expect(pillHandlesGrant(grant(7))).toBe(false);
  expect(pill().phase).toBe('working');
  desktopGrantQueue.set([grant(1005)]);
  expect(pillHandlesGrant(grant(1005))).toBe(true);
  expect(pill()).toMatchObject({ phase: 'ask', title: 'Allow control?' });
  expect(pill().clickThrough).toBeUndefined();
  expect(pill().text).toContain('chrome.exe');
  m.press('grant:old:yes');
  expect(m.grant).not.toHaveBeenCalled();
  m.press('grant:g1:yes');
  expect(m.grant).toHaveBeenCalledWith('g1', true);
  expect(m.reveal).not.toHaveBeenCalled();
  agentPillEnabled.set(false);
  expect(pillHandlesGrant(grant(1005))).toBe(false);
  // Still working with nothing on screen: now it belongs in the chat list.
  expect(m.reveal).toHaveBeenCalledWith('r1');
});

it("lets Spacron's desktop tools through once and asks about anything else", async () => {
  await runPillTask('open Chrome');
  const desktop = { requestId: 1, kind: 'other', title: 'Claude wants to use mcp__spacron-mcp__desktop_click', detail: '' };
  chat({ approvals: [desktop] });
  m.redraw();
  chat({ approvals: [desktop], items: [{ kind: 'tool', text: 'x' }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(m.answer).toHaveBeenCalledTimes(1);
  chat({ approvals: [{ requestId: 2, kind: 'command', title: 'Run a command', detail: 'start chrome' }] });
  expect(pill()).toMatchObject({ phase: 'ask', text: 'Run a command\nstart chrome' });
  m.press('approve:2:no');
  await vi.advanceTimersByTimeAsync(0);
  expect(m.answer.mock.calls[1].slice(2, 4)).toEqual([2, 'decline']);

  const looks = (title: string, kind = 'other') => isDesktopToolApproval({ requestId: 3, kind, title, detail: '' } as never);
  expect(looks('mcp__spacron-mcp__desktop_click', 'command')).toBe(false);
  expect(looks('mcp__evil__desktop_click')).toBe(false);
  expect(looks('Claude wants to use mcp__spacron-mcp__delegate_task')).toBe(false);
  expect(looks('Claude wants to use mcp__spacron-mcp__desktop_click and Bash')).toBe(false);
});

it('with full access allows its own requests and still asks its questions', async () => {
  m.access = 'full-access';
  await runPillTask('open Chrome');
  chat();
  desktopGrantQueue.set([{ ...grant(7), requestId: 'other' }, { ...grant(1005), requestId: 'own' }]);
  expect(pill().phase).toBe('working');
  m.redraw();
  await vi.advanceTimersByTimeAsync(0);
  expect(m.grant.mock.calls).toEqual([['own', true]]);
  desktopGrantQueue.set([]);

  chat({ approvals: [{ requestId: 'cmd', kind: 'command', title: 'Run a command', detail: 'start chrome' }] });
  expect(pill().phase).toBe('working');
  await vi.advanceTimersByTimeAsync(0);
  expect(m.answer.mock.calls[0].slice(2, 4)).toEqual(['cmd', 'accept']);
  chat({ approvals: [{ requestId: 'ask', kind: 'other', title: 'Question', detail: '', questions: [{ id: 'q', text: 'Send it?', options: [{ id: 'y', label: 'Yes' }], allowOther: true }] }] });
  expect(pill()).toMatchObject({ phase: 'ask', text: 'Send it?' });

  // Nothing is allowed for a task the user stopped.
  chat();
  m.press('stop');
  desktopGrantQueue.set([{ ...grant(1005), requestId: 'late' }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.grant).toHaveBeenCalledTimes(1);
  desktopGrantQueue.set([]);

  screenVoice.set(call({}));
  desktopGrantQueue.set([{ ...grant(0), requestId: 'spoken', sessionId: null, chatId: 'voice:1' }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.grant).toHaveBeenLastCalledWith('spoken', true);
});

it('wears the colours of the app theme, and only solid ones', () => {
  const colors = { 'bg-secondary': '#f8f9fa', 'text-primary': '#111827', accent: 'rgba(0, 0, 0, 0.5)' };
  activeTheme.set({ colors } as never);
  expect(pill().theme).toEqual({ bg: '#f8f9fa', fg: '#111827', accent: undefined });
  activeTheme.set({ colors: { ...colors, 'bg-secondary': 'transparent' } } as never);
  expect(pill().theme).toBeUndefined();
  activeTheme.set(null);
});

it('stops the agent and refuses what it was waiting for', async () => {
  await runPillTask('open Chrome');
  chat();
  desktopGrantQueue.set([grant(1005)]);
  m.press('stop');
  expect(m.grant).toHaveBeenCalledWith('g1', false);
  expect(m.interrupt).toHaveBeenCalledWith('claude', -5);
  chat({ status: 'ready' });
  expect(pill().title).toBe('Stopped');
});

it('answers a question by voice', async () => {
  await runPillTask('open the report');
  chat({ approvals: [{ requestId: 4, kind: 'other', title: 'q', detail: '', questions: [
    { header: '', text: 'Which one?', options: [{ id: 'a', label: 'May' }], multiple: false, allowOther: true }] }] });
  expect(pill()).toMatchObject({ phase: 'ask', compose: { live: false } });
  m.press('talk');
  say('the June one');
  await vi.advanceTimersByTimeAsync(4_100);
  expect(m.answer.mock.calls[0][5]).toEqual([{ optionIds: [], other: 'the June one' }]);
  expect(m.start).toHaveBeenCalledTimes(1);
});

it('says why when it cannot start, and gives up on silence', async () => {
  computerUse.set(false);
  m.press('talk');
  expect(m.session.start).not.toHaveBeenCalled();
  expect(pill().buttons?.[0].label).toBe('Open Settings');
  computerUse.set(true);
  m.press('talk');
  await vi.advanceTimersByTimeAsync(12_100);
  expect(pill().text).toBe('I did not hear anything.');
  m.press('talk');
  m.press('close');
  expect(pill().phase).toBe('idle');
  m.start.mockImplementation(async (_t: string, _c: unknown, opts: any) => { opts.onChat('r1'); throw new Error('Not signed in'); });
  await expect(runPillTask('open Chrome')).rejects.toThrow();
  expect(pill()).toMatchObject({ title: 'Could not finish', text: 'Not signed in' });
});

const call = (over: object = {}) => ({
  active: true, name: 'Gemini Live', status: 'Listening', failed: false, settingsTab: null, caption: '', watching: '', muted: false, pendingSend: null,
  toggle: vi.fn(), toggleMute: vi.fn(), dismiss: vi.fn(), ...over,
});

it('does what is typed, once, and adds dictated words to it', async () => {
  let ready = () => {};
  m.start.mockImplementation((_t: string, _c: unknown, opts: any) => new Promise<void>((resolve) => {
    ready = () => { opts.onChat('r1'); resolve(); };
  }));
  m.press('submit', ' open Downloads ');
  m.press('submit', 'open Downloads');
  // This computer could not open it itself, so the agent gets it.
  await vi.advanceTimersByTimeAsync(0);
  // No Stop yet: the text box is cleared only once the agent has the task.
  expect(pill()).toMatchObject({ phase: 'working', hint: 'Dash' });
  expect(pill().canStop).toBeUndefined();
  ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(m.start).toHaveBeenCalledTimes(1);
  expect(m.start.mock.calls[0][0]).toBe('open Downloads');

  chat({ status: 'ready' });
  m.press('talk', 'then open');
  say('the newest file');
  await vi.advanceTimersByTimeAsync(4_100);
  expect(m.start.mock.calls[1][0]).toBe('then open the newest file');
  ready();
});

it('does a simple thing at once without the agent, but not when that may answer the agent', async () => {
  const did = vi.fn(async (name: unknown, _args?: unknown): Promise<unknown> => (name === 'desktop_quick_action' ? '40%' : { text: '' }));
  invoke.mockImplementation(did);
  try {
    m.press('submit', 'Set the volume to 40.');
    expect(pill().phase).toBe('working');
    await vi.advanceTimersByTimeAsync(0);
    expect(did).toHaveBeenCalledWith('desktop_quick_action', { action: 'volume_set', target: '', amount: 40 });
    expect(pill()).toMatchObject({ phase: 'done', title: 'Volume is at 40%', closeLabel: 'Clear' });
    expect(m.start).not.toHaveBeenCalled();
    m.press('close');
    expect(pill().phase).toBe('idle');

    await runPillTask('make it nicer');
    chat({ status: 'ready', items: [{ id: '1', kind: 'assistant', text: 'Which app should I use?' }] });
    m.press('submit', 'open Chrome');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.start).toHaveBeenLastCalledWith('open Chrome', expect.anything(), expect.anything());

    // Words handed over by the voice agent are a model's, so they always go to the agent.
    chat({ status: 'ready' });
    did.mockClear();
    await runPillTask('mute');
    expect(did).not.toHaveBeenCalled();

    computerUse.set(false);
    m.press('submit', 'mute');
    await vi.advanceTimersByTimeAsync(0);
    expect(did).not.toHaveBeenCalled();
  } finally {
    invoke.mockImplementation(async () => ({ text: '' }));
  }
});

it('shows and hides from the title bar, ending a call, and says so when it cannot be drawn', async () => {
  toggleAgentPill();
  expect(pill()).toBeNull();
  toggleAgentPill();
  expect(pill()).toMatchObject({ phase: 'idle', compose: { live: true } });
  expect(m.focus).toHaveBeenCalledTimes(1);
  const live = call();
  screenVoice.set(live);
  toggleAgentPill();
  expect(live.toggle).toHaveBeenCalledTimes(1);

  screenVoice.set(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  m.update.mockImplementation(() => { throw new Error('No handler registered'); });
  toggleAgentPill();
  await vi.advanceTimersByTimeAsync(0);
  expect(m.toast.mock.calls[0][0]).toContain('Close Spacron completely');
});

it('lays a call out as the words being said, then one line each for the window and the work', async () => {
  screenVoice.set(call({ caption: `${'word '.repeat(80)}and the end`, watching: 'Status' }));
  void runPillTask('send it');
  await vi.advanceTimersByTimeAsync(0);
  chat();
  expect(pill().text).toMatch(/^…word .*and the end$/);
  expect(pill().rows).toEqual([
    { label: 'Seeing', text: 'Status', tone: 'see' },
    { label: 'Dash', text: expect.any(String), tone: 'busy' },
  ]);
  screenVoice.set(null);
});

it('tells the agent which windows are open, reading them without asking in full access only', async () => {
  let finish = (_: unknown) => {};
  invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  m.access = 'full-access';
  void runPillTask('open YouTube');
  await vi.advanceTimersByTimeAsync(0);
  const { chatId } = (invoke.mock.calls[0] as unknown as [string, { chatId: string }])[1];
  const listing = { ...grant(0), sessionId: null, chatId, kind: 'window_list' as const };
  expect(pillHandlesGrant(listing)).toBe(true);
  desktopGrantQueue.set([listing]);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.grant).toHaveBeenCalledWith('g1', true);
  desktopGrantQueue.set([]);
  finish({ text: '12 Chrome' });
  await vi.advanceTimersByTimeAsync(0);
  expect(m.start.mock.calls[0][2].windows).toBe('12 Chrome');
  expect(pillHandlesGrant({ ...listing, chatId: 'pill:other' })).toBe(false);
});

it('looks at the screen before it is asked anything, and gives the agent what is in the window in front', async () => {
  const windows = '1 windows:\n- id 12 · "YouTube" · chrome.exe · 900x700 at 0,0';
  let treeTakes = 100;
  invoke.mockImplementation(async (...call: unknown[]) => {
    const { name } = (call[1] ?? {}) as { name?: string };
    if (name === 'desktop_list_windows') return { text: windows };
    if (name !== 'desktop_ui_tree') return undefined;
    await new Promise((resolve) => setTimeout(resolve, treeTakes));
    return { text: 'UI tree of window 12 "YouTube" (chrome.exe), 1 elements:\n[e1] Edit "Search"' };
  });
  const reads = () => invoke.mock.calls.filter(([, args]) => (args as { name?: string })?.name === 'desktop_ui_tree').length;
  try {
    m.press('look');
    await vi.advanceTimersByTimeAsync(200);
    expect(reads()).toBe(0); // Not without full access.

    m.access = 'full-access';
    m.press('look');
    await vi.advanceTimersByTimeAsync(200);
    expect(reads()).toBe(1);
    expect(invoke).toHaveBeenCalledWith('mcp_call_desktop_tool', expect.objectContaining({ name: 'desktop_list_windows', args: expect.objectContaining({ desktop: true }) }));
    expect(m.start).not.toHaveBeenCalled();

    // A window that is slow to read must not hold up the task.
    treeTakes = 60_000;
    void runPillTask('search lofi');
    await vi.advanceTimersByTimeAsync(700);
    expect(m.start.mock.calls[0][2]).toMatchObject({ windows, front: { window: '12', controls: expect.stringContaining('Search') } });
  } finally {
    invoke.mockImplementation(async () => ({ text: '' }));
  }
});

it('runs the voice agent from the pill and asks its questions there', async () => {
  const idle = call({ active: false, status: '' });
  screenVoice.set(idle);
  m.press('live');
  expect(idle.toggle).toHaveBeenCalledTimes(1);

  const live = call({ caption: 'Opening it' });
  screenVoice.set(live);
  expect(pill()).toMatchObject({ phase: 'live', title: 'Listening', text: 'Opening it', canStop: true, mic: 'on', buttons: [] });
  m.press('mute');
  expect(live.toggleMute).toHaveBeenCalledTimes(1);
  screenVoice.set(call({ muted: true, status: 'Mic muted' }));
  expect(pill().mic).toBe('muted');
  screenVoice.set(live);
  m.press('moved', 'bottom-left');
  expect(pill().spot).toBe('bottom-left');
  const asked = { ...grant(0), sessionId: null, chatId: 'voice:1' };
  desktopGrantQueue.set([asked]);
  expect(pillHandlesGrant(asked)).toBe(true);
  expect(pill().text).toContain('go to Gemini Live');
  m.press('grant:g1:yes');
  expect(m.grant).toHaveBeenCalledWith('g1', true);
  desktopGrantQueue.set([]);

  const send = vi.fn();
  screenVoice.set(call({ pendingSend: { text: 'Delete it', answer: send } }));
  expect(pill()).toMatchObject({ phase: 'ask', text: 'Delete it' });
  m.press('send:no');
  expect(send).toHaveBeenCalledWith(false);

  screenVoice.set(live);
  m.press('stop');
  expect(live.toggle).toHaveBeenCalled();
  screenVoice.set(call({ active: false, failed: true, status: 'Save a Gemini key first.', settingsTab: 'models' }));
  expect(pill()).toMatchObject({ phase: 'done', text: 'Save a Gemini key first.' });
  m.press('settings');
  expect(m.settings).toHaveBeenCalledWith('models');
});

it('tells the voice agent when the work is done, what came of it, and what is being asked', async () => {
  screenVoice.set(call({}));
  await runPillTask('open Chrome');
  chat({ items: [{ kind: 'user', text: 'x' }, { kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__desktop_type' }] });
  expect(get(pillAgentState)).toEqual({ busy: true, waitingForApproval: false, reply: '', currentActivity: 'Typing' });
  chat({ approvals: [{ requestId: 1, kind: 'command', title: 'Run rm', detail: '' }] });
  expect(get(pillAgentState)).toMatchObject({ waitingForApproval: true, approvalSummary: 'Allow this?: Run rm' });
  // The pill shortens a long reply; the voice agent gets all of it.
  chat({ status: 'ready', items: [{ kind: 'user', text: 'x' }, { kind: 'assistant', text: 'a'.repeat(3_000) }] });
  expect(get(pillAgentState)).toEqual({ busy: false, waitingForApproval: false, reply: 'a'.repeat(3_000) });
  screenVoice.set(null);
  expect(pill().text).toHaveLength(1_500);
  expect(pill().buttons).toMatchObject([{ id: 'open', top: true }]);
  chat({ status: 'failed', error: 'No credit' });
  expect(get(pillAgentState).reply).toContain('No credit');
});

it('names the latest step', () => {
  expect(progressLabel([])).toBe('Starting');
  expect(progressLabel([{ id: '1', kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__desktop_screenshot' }] as never)).toBe('Looking at the screen');
  expect(progressLabel([{ id: '2', kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__desktop_annotate' }] as never)).toBe('Highlighting on screen');
  expect(progressLabel([{ id: '3', kind: 'tool', text: '', toolName: 'mcp__spacron-mcp__desktop_actions' }] as never)).toBe('Working in the app');
});

it('always asks before risky actions even when Full access is on, and stops on the global stop shortcut', async () => {
  m.access = 'full-access';
  await runPillTask('send the email');
  chat();
  const confirmReq = {
    requestId: 'c1',
    sessionId: 1005,
    chatId: null,
    agentName: 'Claude Code',
    kind: 'confirm' as const,
    windowTitle: 'Gmail',
    process: 'chrome.exe',
    reason: 'Send the draft',
    action: 'click Button "Send"',
  };
  desktopGrantQueue.set([confirmReq]);
  await Promise.resolve();
  expect(m.grant).not.toHaveBeenCalled();
  expect(pill()).toMatchObject({ phase: 'ask', title: 'Confirm action?' });
  expect(pill().text).toContain('click Button "Send"');
  expect(pill().buttons?.map((b) => b.label)).toEqual(['Allow once', 'Cancel']);
  m.press('grant:c1:no');
  expect(m.grant).toHaveBeenCalledWith('c1', false);
  desktopGrantQueue.set([]);

  // Global stop shortcut (Ctrl+Alt+Esc or Escape twice) stops the active pill task immediately.
  desktopStopCounter.update((n) => n + 1);
  expect(m.interrupt).toHaveBeenCalled();
  expect(pill()).toMatchObject({ phase: 'done', title: 'Stopped' });
});

it('does not ask before risky actions once the user turned that off', async () => {
  m.access = 'full-access';
  m.skipConfirm = true;
  await runPillTask('send the email');
  chat();
  desktopGrantQueue.set([{ ...grant(1005), requestId: 'risky', kind: 'confirm', action: 'click Button "Send"', sensitive: false } as never]);
  await vi.waitFor(() => expect(m.grant).toHaveBeenCalledWith('risky', true));
  expect(pill().phase).toBe('working');
  // Paying is still the user's to allow.
  desktopGrantQueue.set([{ ...grant(1005), requestId: 'pay', kind: 'confirm', action: 'click Button "Pay"', sensitive: true } as never]);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.grant).not.toHaveBeenCalledWith('pay', true);
  expect(pill().phase).toBe('ask');
  desktopGrantQueue.set([]);
});

it('has the picked agent started before the first message, and only while it is needed', async () => {
  const { computerAgentLoading } = await import('./computer-agent-ready');
  const { computerAgentPicks } = await import('./computer-agent');
  const choice = { provider: 'claude', model: null, access: 'ask' };
  agentPillEnabled.set(false);
  expect(m.keep).toHaveBeenLastCalledWith(null);
  agentPillEnabled.set(true);
  expect(m.keep).toHaveBeenLastCalledWith(choice);
  computerUse.set(false);
  expect(m.keep).toHaveBeenLastCalledWith(null);
  computerUse.set(true);
  m.keep.mockClear();
  computerAgentPicks.set(1);
  expect(m.keep).toHaveBeenLastCalledWith(choice);
  computerAgentLoading.set(true);
  expect(pill().compose?.placeholder).toBe('Dash is loading, but you can type');
  computerAgentLoading.set(false);

  // The next message goes to the chat that is open, so no second agent waits.
  await runPillTask('open Chrome');
  expect(m.keep).toHaveBeenLastCalledWith(null);
  chat({ status: 'ready', items: [{ kind: 'user', text: 'x' }] });
  m.press('close');
  expect(m.stopAgent).toHaveBeenCalledWith('r1');
  expect(m.keep).toHaveBeenLastCalledWith(choice);
});

it('remembers where it was dragged to', () => {
  m.press('moved', 'bottom-left');
  m.press('talk');
  expect(pill().spot).toBe('bottom-left');
  m.press('close');
});

it('revokes grants immediately if full access is turned off mid-task', async () => {
  m.access = 'full-access';
  await runPillTask('open Notepad');
  chat({ status: 'working' });
  m.access = 'ask';
  computerAgentPicks.update((c) => c + 1);
  expect(m.revokeGrant).toHaveBeenCalledWith('s:1005');
  // The next desktop grant request must ask instead of auto-allowing.
  desktopGrantQueue.set([grant(1005)]);
  await vi.runAllTimersAsync();
  expect(m.grant).not.toHaveBeenCalled();
  expect(pill().phase).toBe('ask');
  m.press('stop');
});

it('offers to continue after a crash without repeating any action on its own', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => { saved.set(k, v); },
    removeItem: (k: string) => { saved.delete(k); },
  });
  try {
    saved.set('spacron_dash_interrupted_task', JSON.stringify({ recordId: 'r1', agentName: 'Dash', choice: '{}' }));
    recoverDashAfterCrash();
    expect(m.start).not.toHaveBeenCalled();
    expect(pill().title).toBe('Dash restarted');
    expect(pill().buttons?.some((b) => b.id === 'continue-recovery' && b.label === 'Continue')).toBe(true);
    expect(pill().buttons?.some((b) => b.id === 'open' && b.label === 'Open chat')).toBe(true);

    // Clicking Continue asks the agent to check the screen first before acting.
    m.press('continue-recovery');
    await Promise.resolve();
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.start.mock.calls[0][0]).toContain('do not repeat an action that already happened');
    chat({ status: 'ready' });
  } finally {
    vi.unstubAllGlobals();
  }
});
