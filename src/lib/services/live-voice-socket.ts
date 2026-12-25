import { invoke } from '@tauri-apps/api/core';
import { downsamplePcmChunks } from './voice-input';
import type { LiveVoiceSettings } from './live-voice-settings';
import { liveVoiceVocabulary } from './live-voice-vocabulary';

const rate = 24000;
// Google defaults to a 30-minute token lifetime. Leave time to complete setup.
const geminiTokenReuseMs = 29 * 60 * 1000;
type VoiceEvent = Record<string, any>;

/**
 * Inline AudioWorkletProcessor that collects ~20 ms frames off the main thread
 * and transfers them to the socket sender, avoiding ScriptProcessorNode's
 * ~85 ms main-thread jitter under heavy IDE/chat UI updates.
 */
const CAPTURE_WORKLET_NAME = 'spacron-voice-capture';
const CAPTURE_WORKLET_SOURCE = `
class SpacronVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.target = Math.max(128, Math.round(sampleRate * 0.02));
    this.buffer = new Float32Array(this.target);
    this.offset = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || !channel.length) return true;
    let i = 0;
    while (i < channel.length) {
      const space = this.target - this.offset;
      const take = Math.min(space, channel.length - i);
      this.buffer.set(channel.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset >= this.target) {
        const chunk = this.buffer;
        this.port.postMessage(chunk, [chunk.buffer]);
        this.buffer = new Float32Array(this.target);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${CAPTURE_WORKLET_NAME}', SpacronVoiceCaptureProcessor);
`;

/** Gemini hangs up after two minutes without input, which a muted call reaches. */
const GEMINI_IDLE_MS = 60_000;
/** Speech kept while there is no session to hear it: 15 seconds of 20 ms chunks. */
const MAX_WAITING_AUDIO = 750;
/** Quiet that ends the user's turn. Long enough to stop and think in the middle of a request; a cut-off request is acted on half heard. */
const END_OF_SPEECH_MS = 1200;

export function connectVoiceSocket(options: {
  settings: LiveVoiceSettings;
  instructions: string;
  tools: object[];
  stream?: MediaStream;
  onOpen: () => void;
  onEvent: (event: VoiceEvent) => void;
  onError: (message: string, canRestart?: boolean) => void;
}) {
  const { settings, stream, onEvent, onError } = options;
  const gateway = settings.provider === 'vercel';
  const gemini = settings.provider === 'google';
  const inputRate = gemini ? 16000 : rate;
  const context = new AudioContext();
  let socket: WebSocket | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let capture: ScriptProcessorNode | AudioWorkletNode | undefined;
  let captureStarting = false;
  let captureWorkletUrl: string | undefined;
  let closed = false;
  let playbackEnd = 0;
  let responseDone = false;
  const playback = new Set<AudioBufferSourceNode>();
  const pendingCalls = new Map<string, VoiceEvent>();
  const toolNames = new Map<string, string>();
  const geminiToolResponses: VoiceEvent[] = [];
  let geminiOutputTranscript = '';
  let resumeHandle: string | undefined;
  let resumeTimeout: ReturnType<typeof setTimeout> | undefined;
  let geminiReady = false;
  let geminiAcceptsAudio = false;
  let sessionOpen = false;
  const waitingAudio: VoiceEvent[] = [];
  let geminiClosing = false;
  let geminiToken: { secret: string; requestedAt: number } | undefined;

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
    geminiToken = undefined;
    clearTimeout(resumeTimeout);
    stopPlayback();
    source?.disconnect();
    if (capture && 'port' in capture) capture.port.onmessage = null;
    capture?.disconnect();
    if (captureWorkletUrl) {
      URL.revokeObjectURL(captureWorkletUrl);
      captureWorkletUrl = undefined;
    }
    socket?.close();
    void context.close().catch(() => {});
  }

  function write(event: VoiceEvent) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  }

  /** Send microphone audio, or keep it until the session is there to hear it. */
  function sendAudio(event: VoiceEvent) {
    if (gemini ? geminiAcceptsAudio : sessionOpen) { write(event); return; }
    waitingAudio.push(event);
    if (waitingAudio.length > MAX_WAITING_AUDIO) waitingAudio.shift();
  }

  function sendWaitingAudio() {
    for (const event of waitingAudio.splice(0)) write(event);
  }

  /** Show the live model one JPEG picture (Gemini video frame or OpenAI-compatible input_image). */
  function sendImage(data: string): boolean {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    if (gemini) {
      if (!geminiAcceptsAudio) return false;
      write({ realtimeInput: { video: { data, mimeType: 'image/jpeg' } } });
      return true;
    }
    write({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${data}` }],
      },
    });
    return true;
  }

  function send(event: VoiceEvent) {
    if (gemini) {
      if (event.type === 'response.create' && event.response?.instructions) {
        write({ realtimeInput: { text: event.response.instructions } });
      } else if (event.type === 'conversation.item.create' && event.item?.type === 'function_call_output') {
        const { call_id: id, output } = event.item;
        const name = toolNames.get(id);
        if (!name) return;
        toolNames.delete(id);
        geminiToolResponses.push({ id, name, response: { result: JSON.parse(output) } });
        if (!toolNames.size) {
          write({ toolResponse: { functionResponses: geminiToolResponses.splice(0) } });
        }
      }
    } else if (!gateway) {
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
    'audio-transcript-delta': 'response.output_audio_transcript.delta',
    'audio-transcript-done': 'response.output_audio_transcript.done',
    'response-created': 'response.created',
  };

  function receiveGemini(event: VoiceEvent) {
    if (event.goAway) geminiClosing = true;
    if (event.sessionResumptionUpdate?.resumable && event.sessionResumptionUpdate.newHandle) {
      resumeHandle = event.sessionResumptionUpdate.newHandle;
    }
    if (event.setupComplete) {
      geminiClosing = false;
      geminiAcceptsAudio = true;
      clearTimeout(resumeTimeout);
      sendWaitingAudio();
      if (!geminiReady) {
        geminiReady = true;
        options.onOpen();
      } else {
        onEvent({ type: 'connection.resumed' });
      }
      return;
    }
    const cancelledIds: string[] = event.toolCallCancellation?.ids ?? [];
    if (cancelledIds.length) {
      for (const id of cancelledIds) toolNames.delete(id);
      // Results that were only waiting for a call that will never answer.
      if (!toolNames.size && geminiToolResponses.length) {
        write({ toolResponse: { functionResponses: geminiToolResponses.splice(0) } });
      }
      onEvent({ type: 'tool_calls.cancelled', ids: cancelledIds });
    }
    const calls = event.toolCall?.functionCalls ?? [];
    if (calls.length) {
      for (const { id, name } of calls) toolNames.set(id, name);
      onEvent({ type: 'response.done', response: {
        status: 'completed',
        output: calls.map(({ id, name, args }: VoiceEvent) => ({
          type: 'function_call', call_id: id, name, arguments: JSON.stringify(args ?? {}),
        })),
      } });
    }
    const content = event.serverContent;
    if (!content) return;
    if (content.interrupted) {
      geminiOutputTranscript = '';
      stopPlayback();
      onEvent({ type: 'output_audio_buffer.cleared' });
    }
    if (content.inputTranscription?.text) onEvent({
      type: 'conversation.item.input_audio_transcription.completed',
      transcript: content.inputTranscription.text,
    });
    if (content.outputTranscription?.text) {
      geminiOutputTranscript += content.outputTranscription.text;
      onEvent({ type: 'response.output_audio_transcript.done', transcript: geminiOutputTranscript });
    }
    for (const { inlineData } of content.modelTurn?.parts ?? []) {
      if (inlineData?.mimeType?.startsWith('audio/pcm') && inlineData.data) {
        responseDone = false;
        play(inlineData.data);
      }
    }
    if (content.turnComplete) {
      geminiOutputTranscript = '';
      responseDone = true;
      onEvent({ type: 'response.done' });
      if (!playback.size) onEvent({ type: 'output_audio_buffer.stopped' });
    }
  }

  function startCapture() {
    if (!stream || capture || captureStarting || closed) return;
    captureStarting = true;
    let streaming = false;
    let lastSentAt = Date.now();
    const sendChunk = (raw: Float32Array) => {
      if (closed) return;
      if (!stream.getAudioTracks().some((track) => track.enabled)) {
        if (streaming) {
          streaming = false;
          // The provider only knows the user has finished once it hears quiet, and
          // a muted microphone sends nothing. A second of silence says so at once.
          sendAudio(gemini ? { realtimeInput: { audioStreamEnd: true } }
            : { type: gateway ? 'input-audio-append' : 'input_audio_buffer.append', audio: btoa('\0'.repeat(rate * 2)) });
        } else if (gemini && geminiAcceptsAudio && Date.now() - lastSentAt > GEMINI_IDLE_MS) {
          // A tenth of a second of made-up silence, nothing from the microphone.
          write({ realtimeInput: { audio: { data: btoa('\0'.repeat(3200)), mimeType: 'audio/pcm;rate=16000' } } });
          write({ realtimeInput: { audioStreamEnd: true } });
          lastSentAt = Date.now();
        }
        return;
      }
      const samples = downsamplePcmChunks([raw], context.sampleRate, inputRate);
      if (!samples?.length) return;
      const pcm16 = Int16Array.from(samples, (sample) => Math.max(-1, Math.min(1, sample)) * 32767);
      const audio = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));
      streaming = true;
      lastSentAt = Date.now();
      sendAudio(gemini ? { realtimeInput: { audio: { data: audio, mimeType: 'audio/pcm;rate=16000' } } }
        : { type: gateway ? 'input-audio-append' : 'input_audio_buffer.append', audio });
    };

    const startScriptFallback = () => {
      if (closed || capture) return;
      source ??= context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = (event) => sendChunk(event.inputBuffer.getChannelData(0));
      source.connect(processor);
      processor.connect(context.destination);
      capture = processor;
    };

    const supportsWorklet = typeof AudioWorkletNode !== 'undefined'
      && Boolean(context.audioWorklet?.addModule)
      && typeof URL !== 'undefined'
      && typeof URL.createObjectURL === 'function';

    if (!supportsWorklet) {
      startScriptFallback();
      captureStarting = false;
      return;
    }

    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' }));
    captureWorkletUrl = url;
    void context.audioWorklet.addModule(url)
      .then(() => {
        if (closed) return;
        source ??= context.createMediaStreamSource(stream);
        const worklet = new AudioWorkletNode(context, CAPTURE_WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        });
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) sendChunk(event.data);
        };
        source.connect(worklet);
        capture = worklet;
      })
      .catch(() => {
        if (!closed) startScriptFallback();
      })
      .finally(() => {
        if (captureWorkletUrl === url) {
          URL.revokeObjectURL(url);
          captureWorkletUrl = undefined;
        }
        captureStarting = false;
      });
  }

  let plainTranscription = false;
  async function connect(handle?: string) {
    await context.resume();
    const requestedAt = Date.now();
    // Resume with the credential that opened the session while it is valid.
    // Resumption does not spend another use of Google's single-use token.
    const reusableToken = handle && geminiToken && requestedAt - geminiToken.requestedAt < geminiTokenReuseMs
      ? geminiToken : undefined;
    const secret = reusableToken?.secret ?? await invoke<string>(gemini ? 'google_live_client_token' : gateway ? 'vercel_realtime_client_secret' : 'xai_realtime_client_secret',
      gateway ? { model: settings.model } : {});
    if (closed) return;
    if (gemini && !reusableToken) geminiToken = { secret, requestedAt };
    const model = encodeURIComponent(settings.model);
    socket = gemini
      ? new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(secret)}`)
      : gateway
      ? new WebSocket(`wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=${model}`, ['ai-gateway-realtime.v1', `ai-gateway-auth.${secret}`])
      : new WebSocket(`wss://api.x.ai/v1/realtime?model=${model}`, [`xai-client-secret.${secret}`]);
    if (gemini) socket.binaryType = 'arraybuffer';
    let setupComplete = false;
    socket.onclose = ({ code, reason }) => {
      if (closed) return;
      geminiAcceptsAudio = false;
      clearTimeout(resumeTimeout);
      // An older model may not take the vocabulary: open the call without it.
      if (gemini && code === 1007 && !handle && !setupComplete && !plainTranscription) {
        plainTranscription = true;
        geminiToken = undefined;
        void connect().catch((failure) => { if (!closed) onError(String(failure)); });
        return;
      }
      if (gemini && resumeHandle && (!handle || setupComplete)) {
        const nextHandle = resumeHandle;
        resumeHandle = undefined;
        onEvent({ type: 'connection.reconnecting' });
        resumeTimeout = setTimeout(() => onError('Gemini Live timed out while resuming the voice session.', true), 30000);
        void connect(nextHandle).catch(() => {
          clearTimeout(resumeTimeout);
          if (!closed) onError('Gemini Live could not open a new connection to resume the voice session.', true);
        });
        return;
      }
      if (gemini) {
        const cause = geminiClosing ? 'Gemini Live ended this connection'
          : code === 1006 ? 'The Gemini Live connection dropped'
          : 'Gemini Live closed the connection';
        const detail = reason?.replace(/\b(?:auth_tokens\/|access_token=)\S+/gi, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 200);
        const outcome = handle && !setupComplete ? 'The session could not be resumed.'
          : geminiReady ? 'No resume handle was available.' : '';
        onError([`${cause} (WebSocket ${code}).`, outcome, detail].filter(Boolean).join(' '), geminiReady);
      } else {
        onError('The realtime provider closed the connection.');
      }
    };
    socket.onerror = () => {
      // Gemini's close event follows transport errors and carries the close code.
      if (!closed && !gemini) onError('Could not connect to the realtime provider.');
    };
    socket.onmessage = ({ data }) => {
      try {
        let event = JSON.parse(data instanceof ArrayBuffer ? new TextDecoder().decode(data) : data);
        if (gemini) {
          if (event.setupComplete) setupComplete = true;
          receiveGemini(event);
          return;
        }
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
      if (gemini) {
        write({ setup: {
          model: `models/${settings.model.replace(/^models\//, '')}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            ...(voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}),
          },
          systemInstruction: { parts: [{ text: instructions }] },
          inputAudioTranscription: plainTranscription ? {} : { customVocabulary: liveVoiceVocabulary() },
          outputAudioTranscription: {},
          ...(stream ? { realtimeInputConfig: { automaticActivityDetection: {
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
            endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
            prefixPaddingMs: 100,
            silenceDurationMs: END_OF_SPEECH_MS,
          } } } : {}),
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: handle ? { handle } : {},
          ...(tools.length ? { tools: [{
            functionDeclarations: tools.map(({ type: _type, parameters, ...tool }: VoiceEvent) => ({
              ...tool, ...(parameters?.properties && Object.keys(parameters.properties).length ? { parametersJsonSchema: parameters } : {}),
            })),
          }] } : {}),
        } });
        return;
      }
      if (gateway) {
        write({ type: 'session-update', config: {
          instructions, tools, ...(voice ? { voice } : {}), outputModalities: ['audio'], inputAudioFormat: pcm, outputAudioFormat: pcm,
          inputAudioTranscription: settings.model.startsWith('openai/') ? { model: 'gpt-4o-transcribe' } : {},
          turnDetection: stream ? { type: 'server-vad', threshold: 0.5, prefixPaddingMs: 300, silenceDurationMs: END_OF_SPEECH_MS } : null,
        } });
      } else {
        write({ type: 'session.update', session: {
          instructions, tools, voice, audio: {
            input: { format: pcm, transcription: { keyterms: liveVoiceVocabulary() } }, output: { format: pcm },
          },
          turn_detection: stream ? { type: 'server_vad' } : null,
          // Grok Voice 3 thinks hard before every answer unless told not to.
          ...(/^grok-voice-(?:latest|3)/.test(settings.model) ? { reasoning: { effort: 'none' } } : {}),
        } });
      }
      sessionOpen = true;
      sendWaitingAudio();
      options.onOpen();
    };
  }
  // Listen from the start, so words said while connecting are not lost.
  startCapture();
  void connect().catch((failure) => { if (!closed) onError(String(failure)); });

  return { close, send, sendImage };
}
