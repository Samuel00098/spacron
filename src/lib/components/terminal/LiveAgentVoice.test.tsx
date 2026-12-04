// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LiveAgentVoice from './LiveAgentVoice';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => 'answer') }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('dispatches completed voice requests and releases the microphone without cancelling the task', async () => {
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
  expect(track.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(onSend).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(navigator, 'mediaDevices');
});
