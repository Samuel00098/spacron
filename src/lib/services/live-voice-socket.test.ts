import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { connectVoiceSocket } from './live-voice-socket';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'temporary-token') }));
vi.mock('./voice-input', () => ({ downsamplePcmChunks: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['xai', 'xai_realtime_client_secret', 'session.update', 'response.create'],
  ['vercel', 'vercel_realtime_client_secret', 'session-update', 'response-create'],
] as const)('plays a sample through the %s protocol', async (provider, command, setupType, responseType) => {
  const events: { type: string }[] = [];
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
  let ws: { onopen?: () => void; onmessage?: (event: { data: string }) => void } | undefined;
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    send = write;
    close = close;
    constructor() { ws = this; }
  });
  const onEvent = vi.fn();
  const transport = connectVoiceSocket({
    settings: { provider, model: 'account-model', voice: '' },
    instructions: 'Play a sample.', tools: [], onEvent, onError: vi.fn(),
    onOpen: () => transport.send({ type: 'response.create', response: { instructions: 'Hello' } }),
  });
  await vi.waitFor(() => expect(ws).toBeDefined());
  ws!.onopen!();
  expect(invoke).toHaveBeenCalledWith(command, provider === 'vercel' ? { model: 'account-model' } : {});
  expect(events[0].type).toBe(setupType);
  expect(events.at(-1)?.type).toBe(responseType);
  ws!.onmessage!({ data: JSON.stringify({ type: provider === 'vercel' ? 'audio-delta' : 'response.output_audio.delta', delta: 'AAA=' }) });
  expect(audioStart).toHaveBeenCalledOnce();
  ws!.onmessage!({ data: JSON.stringify({ type: provider === 'vercel' ? 'response-done' : 'response.done' }) });
  node.onended();
  expect(onEvent).toHaveBeenLastCalledWith({ type: 'output_audio_buffer.stopped' });
  transport.close();
  expect(close).toHaveBeenCalledOnce();
});
