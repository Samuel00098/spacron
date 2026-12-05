// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { readAloudSuppressed } from '$lib/services/read-aloud';
import { clearConversationHistory, conversationHistory, voiceHistoryRetention } from '$lib/stores/voiceHistory';
import LiveAgentVoice from './LiveAgentVoice';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'answer') }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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

it('uses an icon mute toggle and only renders agent reply captions on a single-line container', async () => {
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
  expect(screen.queryByText('User spoken text')).toBeNull();

  await act(async () => channel.onmessage({ data: '{"type":"response.output_audio_transcript.done","transcript":"Agent spoken reply"}' }));
  const caption = screen.getByText('Agent spoken reply');
  expect(caption.className).toContain('terminal-chat-live-voice-caption');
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
