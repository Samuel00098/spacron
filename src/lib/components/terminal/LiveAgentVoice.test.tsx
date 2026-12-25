// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { readAloudSuppressed } from '$lib/services/read-aloud';
import { clearConversationHistory, conversationHistory, voiceHistoryRetention } from '$lib/stores/voiceHistory';
import { setDesktopToolsAvailable } from '$lib/services/orchestrator/brain-tools';
import LiveAgentVoice, { type ScreenVoiceView } from './LiveAgentVoice';

const mockKeychain = vi.hoisted(() => ({
  providerApiKeyExists: vi.fn(async (_provider: string) => false),
  listProviderModels: vi.fn(async () => [] as { id: string; supported?: boolean }[]),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'answer') }));
vi.mock('$lib/services/ai-keychain', () => mockKeychain);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mockKeychain.providerApiKeyExists.mockReset().mockResolvedValue(false);
  mockKeychain.listProviderModels.mockReset().mockResolvedValue([]);
});

it('dispatches completed voice requests and releases the microphone without cancelling the task', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ provider: 'custom:voice', model: 'catalog-model', voice: 'StudioVoice' }),
  });
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: async (_event: { data: string }) => {} });
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  const close = vi.fn();
  const setRemoteDescription = vi.fn(async () => channel.onopen());
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = setRemoteDescription;
    close = close;
  });
  const onSend = vi.fn(async () => 'Sent');
  render(<LiveAgentVoice disabled={false} agentState={{ busy: false, waitingForApproval: false, reply: '' }} onSend={onSend} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Listening'));
  expect(get(readAloudSuppressed)).toBe(true);
  expect(invoke).toHaveBeenCalledWith('openai_realtime_connect', expect.objectContaining({
    provider: 'custom:voice', model: 'catalog-model', voice: 'StudioVoice',
  }));
  const complete = (status: string) => channel.onmessage({ data: JSON.stringify({
    type: 'response.done',
    response: { status, output: [{ type: 'function_call', name: 'send_to_agent', call_id: 'task', arguments: '{"text":"Fix the preview"}' }] },
  }) });
  await act(async () => complete('cancelled'));
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => complete('completed'));
  expect(onSend).toHaveBeenCalledExactlyOnceWith('Fix the preview');
  expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('function_call_output'));
  fireEvent.click(screen.getByRole('button', { name: 'End voice' }));
  expect(get(readAloudSuppressed)).toBe(false);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(onSend).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('requests a playable sample without capturing the microphone or enabling agent tools', async () => {
  const channel = { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: (_event: { data: string }) => {} };
  const addTransceiver = vi.fn();
  const close = vi.fn();
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTransceiver = addTransceiver;
    setRemoteDescription = async () => channel.onopen();
    close = close;
  });
  render(<LiveAgentVoice disabled={false} preview={{ provider: 'openai', model: 'selected-model', voice: 'sage' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Play voice test' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Playing sample'));
  expect(addTransceiver).toHaveBeenCalledWith('audio', { direction: 'recvonly' });
  expect(invoke).toHaveBeenCalledWith('openai_realtime_connect', expect.objectContaining({
    model: 'selected-model', voice: 'sage', tools: [],
  }));
  expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('response.create'));
  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.done","transcript":"Hello, this is your Spacron live voice."}' }));
  expect(screen.queryByText('Hello, this is your Spacron live voice.')).toBeNull();
  await act(async () => channel.onmessage({ data: '{"type":"output_audio_buffer.stopped"}' }));
  expect(close).toHaveBeenCalledOnce();
});

it('uses an icon mute toggle, shows what it heard until the reply starts, and survives one failed turn', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ provider: 'openai', model: 'gpt-realtime', voice: 'alloy' }),
  });
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: async (_event: { data: string }) => {} });
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });
  render(<LiveAgentVoice disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Listening'));

  const muteButton = screen.getByRole('button', { name: 'Mute microphone' });
  expect(muteButton.textContent).toBe('');
  fireEvent.click(muteButton);
  expect(track.enabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Unmute microphone' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('Mic muted');

  await act(async () => channel.onmessage({ data: '{"type":"conversation.item.input_audio_transcription.completed","transcript":"User spoken text"}' }));
  expect(screen.getByText('You: User spoken text')).toBeTruthy();

  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.done","transcript":"Agent spoken reply"}' }));
  const caption = screen.getByText('Agent spoken reply');
  expect(caption.className).toContain('terminal-chat-live-voice-caption');
  // A late transcript of the question must not replace the answer to it.
  await act(async () => channel.onmessage({ data: '{"type":"conversation.item.input_audio_transcription.completed","transcript":"Late text"}' }));
  expect(screen.queryByText('You: Late text')).toBeNull();

  await act(async () => channel.onmessage({ data: '{"type":"input_audio_buffer.speech_started"}' }));
  await act(async () => channel.onmessage({ data: '{"type":"error","error":{"message":"One bad turn"}}' }));
  expect(screen.getByRole('button', { name: 'End voice' })).toBeTruthy();
  await act(async () => channel.onmessage({ data: '{"type":"response.done","response":{"status":"failed","status_details":{"error":{"message":"Rate limit"}}}}' }));
  expect(screen.getByText('The voice service could not answer: Rate limit. Please say it again.')).toBeTruthy();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('records user and assistant turns into conversationHistory and skips preview calls', async () => {
  voiceHistoryRetention.set('forever');
  clearConversationHistory();
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ provider: 'openai', model: 'gpt-realtime', voice: 'alloy' }),
    setItem: () => {},
  });
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: async (_event: { data: string }) => {} });
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });

  render(<LiveAgentVoice disabled={false} historyContext={{ projectName: 'My Project' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Listening'));

  await act(async () => channel.onmessage({ data: '{"type":"conversation.item.input_audio_transcription.completed","transcript":"Check the build"}' }));
  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.done","transcript":"Checking"}' }));
  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.done","transcript":"Checking the build now."}' }));
  await act(async () => channel.onmessage({ data: '{"type":"response.done","response":{"status":"completed","output":[]}}' }));
  fireEvent.click(screen.getByRole('button', { name: 'End voice' }));

  const history = get(conversationHistory);
  expect(history).toHaveLength(1);
  expect(history[0].engine).toBe('openai');
  expect(history[0].model).toBe('gpt-realtime');
  expect(history[0].projectName).toBe('My Project');
  expect(history[0].endedAt).toBeTypeOf('number');
  expect(history[0].turns.map(({ role, text }) => ({ role, text }))).toEqual([
    { role: 'user', text: 'Check the build' },
    { role: 'assistant', text: 'Checking the build now.' },
  ]);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('streams caption deltas, enables mic DSP + deviceId, injects recent context, and supports stop_agent + push-to-talk', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({
      provider: 'openai',
      model: 'gpt-realtime',
      voice: 'alloy',
      deviceId: 'mic-usb-1',
      pushToTalk: true,
    }),
    setItem: () => {},
  });
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: async (_event: { data: string }) => {} });
  const track = { enabled: true, stop: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });

  const onStop = vi.fn(() => 'Stopped the current agent turn.');
  render(
    <LiveAgentVoice
      disabled={false}
      agentState={{
        busy: true,
        waitingForApproval: false,
        reply: '',
        currentActivity: 'Running vitest',
        recentContext: 'User: Fix login redirect\nAgent: Editing auth.ts',
      }}
      onStop={onStop}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Hold Space to talk'));

  expect(getUserMedia).toHaveBeenCalledWith({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { ideal: 'mic-usb-1' },
    },
  });
  expect(track.enabled).toBe(false);
  expect(invoke).toHaveBeenCalledWith('openai_realtime_connect', expect.objectContaining({
    instructions: expect.stringContaining('User: Fix login redirect'),
    tools: expect.arrayContaining([expect.objectContaining({ name: 'stop_agent' })]),
  }));

  // Hold Space to unmute, release to re-mute.
  fireEvent.keyDown(window, { code: 'Space' });
  expect(track.enabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Listening');
  fireEvent.keyUp(window, { code: 'Space' });
  expect(track.enabled).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('Hold Space to talk');

  // Streaming caption deltas appear live before done.
  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.delta","delta":"Stopping "}' }));
  expect(screen.getByText('Stopping')).toBeTruthy();
  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.delta","delta":"the run now."}' }));
  expect(screen.getByText('Stopping the run now.')).toBeTruthy();

  // Calling stop_agent invokes onStop and returns its result.
  await act(async () => channel.onmessage({
    data: JSON.stringify({
      type: 'response.done',
      response: { status: 'completed', output: [{ type: 'function_call', name: 'stop_agent', call_id: 'stop-1', arguments: '{}' }] },
    }),
  }));
  expect(onStop).toHaveBeenCalledOnce();
  expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('Stopped the current agent turn.'));

  fireEvent.click(screen.getByRole('button', { name: 'End voice' }));
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('auto-selects a realtime model from a configured API key when no Live Voice model is saved yet', async () => {
  const saved: string[] = [];
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: (_k: string, v: string) => saved.push(v),
  });
  mockKeychain.providerApiKeyExists.mockImplementation(async (p: string) => p === 'openai');
  mockKeychain.listProviderModels.mockResolvedValue([{ id: 'gpt-realtime', supported: true }]);
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), onopen: () => {}, onmessage: async () => {} });
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });

  render(<LiveAgentVoice disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Listening'));
  expect(invoke).toHaveBeenCalledWith('openai_realtime_connect', expect.objectContaining({
    provider: 'openai',
    model: 'gpt-realtime',
    voice: 'alloy',
  }));
  expect(saved.some((entry) => entry.includes('"model":"gpt-realtime"'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'End voice' }));
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('finds the request even when the voice model renames the argument', async () => {
  const { requestText } = await import('./LiveAgentVoice');
  expect(requestText('{"text":"fix it"}')).toBe('fix it');
  expect(requestText('{"request":"fix it"}')).toBe('fix it');
  expect(requestText('{"anything":"fix it"}')).toBe('fix it');
  expect(requestText('{}')).toBe('');
  expect(requestText(undefined)).toBe('');
});

it('runs the computer agent call on Gemini when picked, with only the window tools, whatever Live Voice uses', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'spacron_live_voice_settings'
      ? JSON.stringify({ provider: 'openai', model: 'gpt-realtime', voice: 'alloy', pushToTalk: true })
      : key === 'spacron_computer_agent_voice' ? '{"provider":"google"}' : null,
    setItem,
  });
  let view!: ScreenVoiceView;
  const onScreenView = (next: ScreenVoiceView) => { view = next; };
  render(<LiveAgentVoice onScreenView={onScreenView} disabled={false} />);
  expect(screen.queryByRole('button')).toBeNull();
  const press = () => act(() => view.toggle());

  press();
  expect(view).toMatchObject({ active: false, failed: true, settingsTab: 'computer-agent' });
  expect(view.status).toContain('Allow computer use');

  setDesktopToolsAvailable(true);
  press();
  await waitFor(() => expect(view.status).toContain('Save a Gemini Live key'));

  mockKeychain.providerApiKeyExists.mockResolvedValue(true);
  mockKeychain.listProviderModels.mockResolvedValue([{ id: 'gemini-live-1' }]);
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('AudioContext', class {
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
    createScriptProcessor = () => ({ connect: () => {}, disconnect: () => {} });
  });
  let ws!: { onopen: () => void };
  const sent: Record<string, any>[] = [];
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    constructor() { ws = this as unknown as typeof ws; }
    send = (data: string) => sent.push(JSON.parse(data));
    close = () => {};
  });
  press();
  await waitFor(() => expect(ws).toBeDefined());
  ws.onopen();
  expect(sent[0].setup.model).toContain('gemini-live-1');
  const tools = sent[0].setup.tools[0].functionDeclarations.map(({ name }: { name: string }) => name);
  expect(tools).toContain('desktop_click');
  expect(tools.every((name: string) => name.startsWith('desktop_'))).toBe(true);
  expect(track.enabled).toBe(true);
  expect(setItem.mock.calls.some(([key]) => key === 'spacron_live_voice_settings')).toBe(false);

  expect(view).toMatchObject({ active: true, name: 'Gemini Live' });
  press();
  expect(view.active).toBe(false);
  expect(track.stop).toHaveBeenCalled();
  setDesktopToolsAvailable(false);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it.each([true, false])('gives Gemini the window tools only when both switches are on (computer use %s)', async (computerUseOn) => {
  setDesktopToolsAvailable(computerUseOn);
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({ provider: 'google', model: 'gemini-live-1', voice: 'Kore', desktopControl: true }),
    setItem: () => {},
  });
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('AudioContext', class {
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
    createScriptProcessor = () => ({ connect: () => {}, disconnect: () => {} });
  });
  let ws!: { onopen: () => void; onmessage: (event: { data: string }) => void };
  const sent: Record<string, any>[] = [];
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    constructor() { ws = this as unknown as typeof ws; }
    send = (data: string) => sent.push(JSON.parse(data));
    close = () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command) => command === 'mcp_desktop_live_frame' ? { data: '/9j/', title: 'Notes' } : 'token');
  const onSend = vi.fn(async () => 'Sent');
  const onApproval = vi.fn(() => 'Done');
  render(<LiveAgentVoice disabled={false} onSend={onSend} onApproval={onApproval} />);
  fireEvent.click(screen.getByRole('button', { name: 'Live voice' }));
  await waitFor(() => expect(ws).toBeDefined());
  ws.onopen();
  const tools = sent[0].setup.tools[0].functionDeclarations.map(({ name }: { name: string }) => name);
  expect(tools.includes('desktop_click')).toBe(computerUseOn);
  expect(tools).toContain('send_to_agent');
  if (computerUseOn) {
    const receive = (event: object) => act(async () => ws.onmessage({ data: JSON.stringify(event) }));
    await receive({ setupComplete: {} });
    await receive({ toolCall: { functionCalls: [{ id: 'look', name: 'desktop_screenshot', args: { window: '7', reason: 'Look' } }] } });
    await waitFor(() => expect(sent.at(-1)).toHaveProperty('toolResponse'));
    expect(sent.at(-2)).toEqual({ realtimeInput: { video: { data: '/9j/', mimeType: 'image/jpeg' } } });
    expect(screen.getByText('Seeing Notes')).toBeTruthy();

    // Words on the screen may have written this, so the user checks it.
    await receive({ toolCall: { functionCalls: [{ id: 'send', name: 'send_to_agent', args: { text: 'Delete it all' } }] } });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Don’t send' }));
    await waitFor(() => expect(sent.at(-1)?.toolResponse.functionResponses[0].response.result.sent).toBe(false));
    expect(onSend).not.toHaveBeenCalled();
    await receive({ toolCall: { functionCalls: [{ id: 'yes', name: 'answer_approval', args: { decision: 'approve' } }] } });
    expect(onApproval).not.toHaveBeenCalled();
  }
  fireEvent.click(screen.getByRole('button', { name: 'End voice' }));
  if (computerUseOn) expect(invoke).toHaveBeenCalledWith('mcp_desktop_end_chat_turn', { chatId: expect.stringMatching(/^voice:/) });
  setDesktopToolsAvailable(false);
  vi.mocked(invoke).mockReset().mockImplementation(async () => 'answer');
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('runs the computer agent call on OpenAI Realtime with direct screen control when enabled, ordered input_image screenshots, and hand-off', async () => {
  setDesktopToolsAvailable(true);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'spacron_live_voice_settings'
      ? JSON.stringify({ provider: 'openai', model: 'gpt-realtime', voice: 'cedar' })
      : key === 'spacron_computer_agent_voice' ? '{"provider":"openai","controlMode":"direct"}' : null,
    setItem: () => {},
  });
  const baseInvoke = vi.mocked(invoke).getMockImplementation();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'mcp_desktop_live_frame') return { data: 'jpegdata', title: 'Browser' };
    return baseInvoke ? baseInvoke(command, args) : undefined;
  });
  const channel = { readyState: 'open', onopen: () => {}, onmessage: (_event: { data: string }) => {}, send: vi.fn() };
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });
  let view!: ScreenVoiceView;
  const onScreenView = (next: ScreenVoiceView) => { view = next; };
  const onSend = vi.fn(async () => 'Given to the agent.');
  const { rerender } = render(<LiveAgentVoice onScreenView={onScreenView} onSend={onSend} disabled={false} />);
  act(() => view.toggle());
  await waitFor(() => expect(view).toMatchObject({ active: true, status: 'Listening', name: 'OpenAI' }));
  const connect = vi.mocked(invoke).mock.calls.filter(([name]) => name === 'openai_realtime_connect').at(-1)![1] as any;
  expect(connect.voice).toBe('cedar');
  const toolNames = connect.tools.map(({ name }: { name: string }) => name);
  expect(toolNames).toContain('desktop_screenshot');
  expect(toolNames).toContain('desktop_actions');
  expect(toolNames).toContain('send_to_agent');
  expect(connect.instructions).toContain('direct screen control');
  // Taking a screenshot sends function_call_output first, then input_image, then response.create.
  channel.send.mockClear();
  await act(async () => {
    channel.onmessage({ data: JSON.stringify({ type: 'response.done', response: { status: 'completed', output: [
      { type: 'function_call', name: 'desktop_screenshot', call_id: 's1', arguments: '{"window":"42","reason":"See browser"}' },
    ] } }) });
  });
  const sentEvents = channel.send.mock.calls.map(([raw]) => JSON.parse(raw as string));
  expect(sentEvents.map((e) => e.item?.type ?? e.type)).toEqual(['function_call_output', 'message', 'response.create']);
  expect(sentEvents[1].item).toEqual({
    type: 'message',
    role: 'user',
    content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,jpegdata' }],
  });
  await act(async () => {
    channel.onmessage({ data: JSON.stringify({ type: 'response.done', response: { status: 'completed', output: [
      { type: 'function_call', name: 'send_to_agent', call_id: 'c1', arguments: '{"text":"open OBS"}' },
    ] } }) });
  });
  // Because it saw a window, send_to_agent asks for confirmation unless sendsFreely is set.
  await waitFor(() => expect(view.pendingSend?.text).toBe('open OBS'));
  act(() => view.pendingSend?.answer(true));
  await waitFor(() => expect(onSend).toHaveBeenCalledWith('open OBS'));
  // It collects what the job needs before it hands it over.
  expect(connect.instructions).toContain('ask for all of it in one short question');
  // It says how the work went without being asked.
  const withAgent = (agentState: object) => rerender(<LiveAgentVoice onScreenView={onScreenView} onSend={onSend} disabled={false}
    agentState={{ busy: false, waitingForApproval: false, reply: '', ...agentState }} />);
  withAgent({ busy: true });
  withAgent({ reply: 'OBS is open.' });
  await act(async () => { channel.onmessage({ data: '{"type":"response.done","response":{"status":"completed","output":[]}}' }); });
  expect(channel.send).toHaveBeenLastCalledWith(expect.stringContaining('The agent finished'));
  await act(async () => {
    channel.onmessage({ data: JSON.stringify({ type: 'response.done', response: { status: 'completed', output: [
      { type: 'function_call', name: 'agent_status', call_id: 'c2', arguments: '{}' },
    ] } }) });
  });
  expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('OBS is open.'));
  act(() => view.toggle());
  setDesktopToolsAvailable(false);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('hands tasks to the computer agent in delegate mode, keeping only observe/annotate desktop tools', async () => {
  setDesktopToolsAvailable(true);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'spacron_live_voice_settings'
      ? JSON.stringify({ provider: 'openai', model: 'gpt-realtime', voice: 'cedar' })
      : key === 'spacron_computer_agent_voice' ? '{"provider":"openai","controlMode":"delegate"}' : null,
    setItem: () => {},
  });
  const channel = { readyState: 'open', onopen: () => {}, onmessage: (_event: { data: string }) => {}, send: vi.fn() };
  const track = { enabled: true, stop: vi.fn() };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  vi.stubGlobal('RTCPeerConnection', class {
    createDataChannel = () => channel;
    createOffer = async () => ({ sdp: 'offer' });
    setLocalDescription = async () => {};
    localDescription = { sdp: 'offer' };
    addTrack = vi.fn();
    setRemoteDescription = async () => channel.onopen();
    close = vi.fn();
  });
  let view!: ScreenVoiceView;
  const onScreenView = (next: ScreenVoiceView) => { view = next; };
  const onSend = vi.fn(async () => 'Given to the agent.');
  render(<LiveAgentVoice onScreenView={onScreenView} onSend={onSend} disabled={false} />);
  act(() => view.toggle());
  await waitFor(() => expect(view).toMatchObject({ active: true, status: 'Listening', name: 'OpenAI' }));
  const connect = vi.mocked(invoke).mock.calls.filter(([name]) => name === 'openai_realtime_connect').at(-1)![1] as any;
  const toolNames = connect.tools.map(({ name }: { name: string }) => name);
  expect(toolNames).toContain('desktop_screenshot');
  expect(toolNames).toContain('desktop_annotate');
  expect(toolNames).toContain('send_to_agent');
  expect(toolNames).not.toContain('desktop_actions');
  expect(toolNames).not.toContain('desktop_click');
  expect(connect.instructions).toContain('calling send_to_agent');
  act(() => view.toggle());
  setDesktopToolsAvailable(false);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});
