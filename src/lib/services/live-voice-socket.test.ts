import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { connectVoiceSocket } from './live-voice-socket';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'temporary-token') }));
vi.mock('./voice-input', () => ({ downsamplePcmChunks: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['xai', 'xai_realtime_client_secret', 'session.update', 'response.create'],
  ['vercel', 'vercel_realtime_client_secret', 'session-update', 'response-create'],
  ['google', 'google_live_client_token', 'setup', 'realtimeInput'],
] as const)('plays a sample through the %s protocol', async (provider, command, setupType, responseType) => {
  vi.mocked(invoke).mockClear();
  const events: Record<string, unknown>[] = [];
  const write = vi.fn((payload: string) => events.push(JSON.parse(payload)));
  const close = vi.fn();
  const audioStart = vi.fn();
  const node = { buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: audioStart, onended: () => {} };
  vi.stubGlobal('AudioContext', class {
    currentTime = 0;
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    createBuffer = () => ({ duration: 0.1, copyToChannel: vi.fn() });
    createBufferSource = () => node;
  });
  let ws: { onopen?: () => void; onclose?: (event: { code: number; reason?: string }) => void; onmessage?: (event: { data: string }) => void } | undefined;
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onclose?: (event: { code: number; reason?: string }) => void;
    onmessage?: (event: { data: string }) => void;
    send = write;
    close = close;
    constructor() { ws = this; }
  });
  const onEvent = vi.fn();
  const onError = vi.fn();
  const transport = connectVoiceSocket({
    settings: { provider, model: 'account-model', voice: provider === 'google' ? 'Kore' : '' },
    instructions: 'Play a sample.', tools: [], onEvent, onError,
    onOpen: () => transport.send({ type: 'response.create', response: { instructions: 'Hello' } }),
  });
  await vi.waitFor(() => expect(ws).toBeDefined());
  ws!.onopen!();
  expect(invoke).toHaveBeenCalledWith(command, provider === 'vercel' ? { model: 'account-model' } : {});
  const receive = (event: object) => ws!.onmessage!({ data: JSON.stringify(event) });
  if (provider === 'google') {
    expect(events).toEqual([{ setup: expect.objectContaining({
      model: 'models/account-model',
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
    }) }]);
    receive({ setupComplete: {} });
    expect(events.at(-1)?.[responseType]).toEqual({ text: 'Hello' });
    receive({ toolCall: { functionCalls: [{ id: 'call-1', name: 'agent_status' }] } });
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'response.done', response: {
      status: 'completed', output: [{ type: 'function_call', call_id: 'call-1', name: 'agent_status', arguments: '{}' }],
    } });
    transport.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'call-1', output: '{"busy":false}' } });
    expect(events.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'call-1', name: 'agent_status', response: { result: { busy: false } } }] } });
    receive({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }] } } });
  } else {
    expect(events[0].type).toBe(setupType);
    expect(events.at(-1)?.type).toBe(responseType);
    receive({ type: provider === 'vercel' ? 'audio-delta' : 'response.output_audio.delta', delta: 'AAA=' });
  }
  expect(audioStart).toHaveBeenCalledOnce();
  receive(provider === 'google' ? { serverContent: { turnComplete: true } } : { type: provider === 'vercel' ? 'response-done' : 'response.done' });
  node.onended();
  expect(onEvent).toHaveBeenLastCalledWith({ type: 'output_audio_buffer.stopped' });
  if (provider === 'google') {
    const originalSocket = ws;
    receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'resume-1' } });
    receive({ goAway: { timeLeft: '10s' } });
    ws!.onclose!({ code: 1000 });
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'connection.reconnecting' });
    await vi.waitFor(() => expect(ws).not.toBe(originalSocket));
    ws!.onopen!();
    expect(events.at(-1)?.setup).toMatchObject({ sessionResumption: { handle: 'resume-1' } });
    expect(invoke).toHaveBeenCalledTimes(1);
    receive({ setupComplete: {} });
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'connection.resumed' });

    const resumedSocket = ws;
    receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'resume-2' } });
    ws!.onclose!({ code: 1000 });
    await vi.waitFor(() => expect(ws).not.toBe(resumedSocket));
    ws!.onopen!();
    expect(events.at(-1)?.setup).toMatchObject({ sessionResumption: { handle: 'resume-2' } });
    expect(invoke).toHaveBeenCalledTimes(1);
    ws!.onclose!({ code: 1008, reason: 'Invalid resume handle. auth_tokens/example' });
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      'Gemini Live closed the connection (WebSocket 1008). The session could not be resumed. Invalid resume handle. [redacted]',
      true,
    );
  }
  transport.close();
  expect(close).toHaveBeenCalledOnce();
});

it('captures microphone audio off-main-thread via AudioWorkletNode when supported and forwards transcript deltas', async () => {
  const { downsamplePcmChunks } = await import('./voice-input');
  vi.mocked(downsamplePcmChunks).mockReturnValue(new Float32Array([0, 0.5, -0.5, 0]));
  const sent: Record<string, unknown>[] = [];
  const addModule = vi.fn(async () => {});
  let workletPort: { onmessage: ((ev: MessageEvent<Float32Array>) => void) | null } | undefined;
  const connect = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null as ((ev: MessageEvent<Float32Array>) => void) | null };
    disconnect = disconnect;
    constructor() { workletPort = this.port; }
  });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 48000;
    currentTime = 0;
    audioWorklet = { addModule };
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    createMediaStreamSource = () => ({ connect, disconnect });
    createScriptProcessor = vi.fn();
  });
  let ws: { onopen?: () => void; onmessage?: (event: { data: string }) => void } | undefined;
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    send = vi.fn((payload: string) => sent.push(JSON.parse(payload)));
    close = vi.fn();
    constructor() { ws = this; }
  });
  const onEvent = vi.fn();
  const stream = { getAudioTracks: () => [{ enabled: true }] } as unknown as MediaStream;
  const transport = connectVoiceSocket({
    settings: { provider: 'vercel', model: 'openai/gpt-realtime', voice: 'alloy' },
    instructions: 'Assist.',
    tools: [],
    stream,
    onOpen: vi.fn(),
    onEvent,
    onError: vi.fn(),
  });
  await vi.waitFor(() => expect(ws).toBeDefined());
  ws!.onopen!();
  await vi.waitFor(() => expect(addModule).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(workletPort?.onmessage).toBeTypeOf('function'));

  workletPort!.onmessage!({ data: new Float32Array([0.1, 0.2]) } as MessageEvent<Float32Array>);
  expect(sent.some((event) => event.type === 'input-audio-append' && typeof event.audio === 'string')).toBe(true);

  ws!.onmessage!({ data: JSON.stringify({ type: 'audio-transcript-delta', delta: 'Hello ' }) });
  expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'response.output_audio_transcript.delta',
    delta: 'Hello ',
  }));

  transport.close();
  expect(disconnect).toHaveBeenCalled();
});
