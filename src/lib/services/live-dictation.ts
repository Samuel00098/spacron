import { invoke } from '@tauri-apps/api/core';

export const LIVE_MODEL = 'gpt-live-transcribe';

// One ordered channel per utterance. Audio is sent only through the channel,
// never through a second microphone track. The API key stays in the backend.
export function liveDictation(onPartial: (text: string) => void) {
  const pc = new RTCPeerConnection();
  // Negotiate an audio section without attaching a microphone sender.
  pc.addTransceiver('audio', { direction: 'recvonly' });
  const channel = pc.createDataChannel('oai-events');
  let partial = '';
  let closed = false;
  let committing = false;
  let resolve!: (value: string) => void;
  const result = new Promise<string>(done => { resolve = done; });
  const queue: string[] = [];
  let timer = setTimeout(() => close(), 8000);
  function close(text = '') {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    queue.length = 0;
    resolve(text);
    pc.close();
  }
  function send(message: object) {
    if (closed) return;
    const payload = JSON.stringify(message);
    if (channel.readyState !== 'open') {
      if (queue.length >= 128) return close();
      queue.push(payload);
      return;
    }
    try {
      if (channel.bufferedAmount > 512_000) return close();
      channel.send(payload);
    } catch { close(); }
  }
  channel.onopen = () => {
    if (!committing) clearTimeout(timer);
    for (const payload of queue.splice(0)) send(JSON.parse(payload));
  };
  channel.onclose = channel.onerror = () => close();
  channel.onmessage = ({ data }) => {
    if (closed) return;
    try {
      const event = JSON.parse(data);
      if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') close();
      if (event.type === 'conversation.item.input_audio_transcription.delta' && typeof event.delta === 'string') {
        partial += event.delta;
        if (!committing) onPartial(partial);
      }
      if (committing && event.type === 'conversation.item.input_audio_transcription.completed') {
        close(event.transcript?.trim() || '');
      }
    } catch { close(); }
  };
  void (async () => {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const sdp = await invoke<string>('openai_realtime_connect', {
      offerSdp: offer.sdp, model: LIVE_MODEL, provider: 'openai', voice: '', instructions: '', tools: [],
    });
    if (!closed) await pc.setRemoteDescription({ type: 'answer', sdp });
  })().catch(() => close());
  return {
    get failed() { return closed && !committing; },
    close,
    append(audio: string) { send({ type: 'input_audio_buffer.append', audio }); },
    finish() {
      if (!closed && !committing) {
        committing = true;
        clearTimeout(timer);
        timer = setTimeout(() => close(partial.trim()), 1500);
        send({ type: 'input_audio_buffer.commit' });
      }
      return result;
    },
  };
}
