import { invoke } from '@tauri-apps/api/core';

// Input transcription has no ordered final event. Use it only for the live
// draft, then finalize the original recording through Gemini's batch endpoint.
export function geminiDictation(onPartial: (text: string) => void) {
  let socket: WebSocket | undefined;
  let ready = false;
  let closed = false;
  let draft = '';
  const pending: string[] = [];
  const timer = setTimeout(close, 8000);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending.length = 0;
    socket?.close();
  }
  function send(message: object) {
    if (!socket || closed) return;
    if (socket.bufferedAmount > 512_000) return close();
    try { socket.send(JSON.stringify(message)); } catch { close(); }
  }
  function append(data: string) {
    if (closed) return;
    if (!ready) {
      if (pending.length >= 128) return close();
      pending.push(data);
      return;
    }
    send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data } } });
  }
  void invoke<string>('google_live_client_token').then(token => {
    if (closed) return;
    const ws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=' + encodeURIComponent(token));
    socket = ws;
    ws.binaryType = 'arraybuffer';
    ws.onerror = ws.onclose = close;
    ws.onopen = () => send({ setup: {
      model: 'models/gemini-4-live',
      generationConfig: { responseModalities: ['AUDIO'] },
      inputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    } });
    ws.onmessage = ({ data }) => {
      if (closed) return;
      try {
        const event = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
        if (event.error || event.goAway) return close();
        if (event.setupComplete && !ready) {
          clearTimeout(timer);
          ready = true;
          send({ realtimeInput: { activityStart: {} } });
          for (const chunk of pending.splice(0)) append(chunk);
        }
        const text = event.serverContent?.inputTranscription?.text;
        if (typeof text === 'string' && text) {
          draft += text;
          onPartial(draft);
        }
      } catch { close(); }
    };
  }).catch(close);
  return {
    get failed() { return closed; },
    append, close,
    async finish() { close(); return ''; },
  };
}
