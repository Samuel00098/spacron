import { invoke } from '@tauri-apps/api/core';
import { downsamplePcmChunks } from './voice-input';
import type { LiveVoiceSettings } from './live-voice-settings';

const rate = 24000;
type VoiceEvent = Record<string, any>;

export function connectVoiceSocket(options: {
  settings: LiveVoiceSettings;
  instructions: string;
  tools: object[];
  stream?: MediaStream;
  onOpen: () => void;
  onEvent: (event: VoiceEvent) => void;
  onError: (message: string) => void;
}) {
  const { settings, stream, onEvent, onError } = options;
  const gateway = settings.provider === 'vercel';
  const context = new AudioContext();
  let socket: WebSocket | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let capture: ScriptProcessorNode | undefined;
  let closed = false;
  let playbackEnd = 0;
  let responseDone = false;
  const playback = new Set<AudioBufferSourceNode>();
  const pendingCalls = new Map<string, VoiceEvent>();
  const toolNames = new Map<string, string>();

  function stopPlayback() {
    for (const node of playback) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
    playback.clear();
    playbackEnd = 0;
  }

  function close() {
    if (closed) return;
    closed = true;
    stopPlayback();
    source?.disconnect();
    capture?.disconnect();
    socket?.close();
    void context.close().catch(() => {});
  }

  function write(event: VoiceEvent) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  }

  function send(event: VoiceEvent) {
    if (!gateway) {
      if (event.type === 'response.create' && event.response?.instructions) {
        write({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: event.response.instructions }] } });
        write({ type: 'response.create' });
      } else write(event);
    } else if (event.type === 'response.create') {
      if (event.response?.instructions) {
        write({ type: 'conversation-item-create', item: { type: 'text-message', role: 'user', text: event.response.instructions } });
      }
      write({ type: 'response-create' });
    } else if (event.type === 'conversation.item.create' && event.item.type === 'function_call_output') {
      const { call_id, output } = event.item;
      write({ type: 'conversation-item-create', item: { type: 'function-call-output', callId: call_id, name: toolNames.get(call_id), output } });
      toolNames.delete(call_id);
    }
  }

  function play(delta: string) {
    const bytes = Uint8Array.from(atob(delta), (character) => character.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    if (!samples.length) return;
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(Float32Array.from(samples, (sample) => sample / 32768), 0);
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    if (!playback.size) onEvent({ type: 'output_audio_buffer.started' });
    playback.add(node);
    node.onended = () => {
      node.disconnect();
      playback.delete(node);
      if (!playback.size && responseDone) onEvent({ type: 'output_audio_buffer.stopped' });
    };
    const start = Math.max(context.currentTime, playbackEnd);
    node.start(start);
    playbackEnd = start + buffer.duration;
  }

  const gatewayEvents: Record<string, string> = {
    'speech-started': 'input_audio_buffer.speech_started',
    'speech-stopped': 'input_audio_buffer.speech_stopped',
    'input-transcription-completed': 'conversation.item.input_audio_transcription.completed',
    'audio-transcript-done': 'response.output_audio_transcript.done',
    'response-created': 'response.created',
  };

  void (async () => {
    await context.resume();
    const secret = await invoke<string>(gateway ? 'vercel_realtime_client_secret' : 'xai_realtime_client_secret',
      gateway ? { model: settings.model } : {});
    if (closed) return;
    const model = encodeURIComponent(settings.model);
    socket = gateway
      ? new WebSocket(`wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=${model}`, ['ai-gateway-realtime.v1', `ai-gateway-auth.${secret}`])
      : new WebSocket(`wss://api.x.ai/v1/realtime?model=${model}`, [`xai-client-secret.${secret}`]);
    socket.onclose = () => { if (!closed) onError('The realtime provider closed the connection.'); };
    socket.onerror = () => { if (!closed) onError('Could not connect to the realtime provider.'); };
    socket.onmessage = ({ data }) => {
      try {
        let event = JSON.parse(data);
        if (gateway) {
          if (event.type === 'function-call-arguments-done') {
            toolNames.set(event.callId, event.name);
            pendingCalls.set(event.callId, { type: 'function_call', call_id: event.callId, name: event.name, arguments: event.arguments });
            return;
          }
          if (event.type === 'response-done') {
            event = { type: 'response.done', response: { status: event.status, output: [...pendingCalls.values()] } };
            pendingCalls.clear();
          } else if (event.type === 'audio-delta' || event.type === 'audio-chunk') {
            event.type = 'response.output_audio.delta';
          } else {
            event.type = gatewayEvents[event.type] ?? event.type;
          }
        }
        if (event.type === 'response.created') responseDone = false;
        if (event.type === 'input_audio_buffer.speech_started') {
          stopPlayback();
          onEvent(event);
          onEvent({ type: 'output_audio_buffer.cleared' });
          return;
        }
        if (event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta') {
          play(event.delta);
          return;
        }
        onEvent(event);
        if (event.type === 'response.done') {
          responseDone = true;
          if (!playback.size && !event.response?.output?.some((item: VoiceEvent) => item.type === 'function_call')) {
            onEvent({ type: 'output_audio_buffer.stopped' });
          }
        }
      } catch {
        onError('The realtime provider returned an invalid event.');
      }
    };
    socket.onopen = () => {
      const pcm = { type: 'audio/pcm', rate };
      const { instructions, tools } = options;
      const voice = settings.voice.trim();
      if (gateway) {
        write({ type: 'session-update', config: {
          instructions, tools, ...(voice ? { voice } : {}), outputModalities: ['audio'], inputAudioFormat: pcm, outputAudioFormat: pcm,
          inputAudioTranscription: settings.model.startsWith('openai/') ? { model: 'gpt-4o-mini-transcribe' } : {},
          turnDetection: stream ? { type: 'server-vad', threshold: 0.5, prefixPaddingMs: 300, silenceDurationMs: 700 } : null,
        } });
      } else {
        write({ type: 'session.update', session: {
          instructions, tools, voice, audio: { input: { format: pcm }, output: { format: pcm } },
          turn_detection: stream ? { type: 'server_vad' } : null,
        } });
      }
      if (stream) {
        source = context.createMediaStreamSource(stream);
        capture = context.createScriptProcessor(4096, 1, 1);
        capture.onaudioprocess = (event) => {
          if (!stream.getAudioTracks().some((track) => track.enabled)) return;
          const samples = downsamplePcmChunks([event.inputBuffer.getChannelData(0)], context.sampleRate, rate);
          const pcm16 = Int16Array.from(samples, (sample) => Math.max(-1, Math.min(1, sample)) * 32767);
          const audio = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));
          write({ type: gateway ? 'input-audio-append' : 'input_audio_buffer.append', audio });
        };
        source.connect(capture);
        capture.connect(context.destination);
      }
      options.onOpen();
    };
  })().catch((failure) => { if (!closed) onError(String(failure)); });

  return { close, send };
}
