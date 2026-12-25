/**
 * Headless Live Voice session controller (WebRTC + WebSocket realtime voice,
 * mic level meter, desktop vision/control tools, and agent tool dispatch).
 *
 * Extracted from `LiveAgentVoice.tsx` so the computer agent's voice call can
 * run directly inside the hidden Dash engine (`dash.html`) without React or
 * the main window, while `LiveAgentVoice.tsx` stays a thin UI wrapper for chat
 * panes and settings previews.
 */
import { invoke } from '@tauri-apps/api/core';
import {
  getLiveVoiceSettings,
  getScreenVoiceChoice,
  getScreenVoiceControlMode,
  liveVoiceName,
  liveVoiceProviders,
  liveVoiceRequiresVoice,
  forgetScreenVoiceModels,
  resolveDefaultLiveVoiceSettings,
  resolveScreenVoiceSettings,
  type LiveVoiceSettings,
} from '$lib/services/live-voice-settings';
import { connectVoiceSocket } from '$lib/services/live-voice-socket';
import { liveVoiceVocabulary } from '$lib/services/live-voice-vocabulary';
import {
  createVoiceDesktop,
  handOffTool,
  handOffVoiceInstructions,
  isVoiceDesktopTool,
  quickTalk,
  screenVoiceInstructions,
  voiceDesktopInstructions,
  voiceDesktopToolsFor,
} from '$lib/services/live-voice-desktop';
import { getComputerAgentAccess } from '$lib/services/computer-agent-access';
import { getComputerAgentName } from '$lib/services/computer-agent-name';
import { desktopToolsOffered } from '$lib/services/orchestrator/brain-tools';
import type { SettingsTab } from '$lib/types/layout';
import { setReadAloudSuppressed } from '$lib/services/read-aloud';
import {
  appendConversationTurn,
  endConversationRecord,
  startConversationRecord,
} from '$lib/stores/voiceHistory';

const baseTools = [
  {
    type: 'function', name: 'send_to_agent',
    description: 'Send a task or follow-up to the coding agent in this chat. Always pass the full request, in the user’s words, as the text argument.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The complete message to deliver to the coding agent, exactly what the user wants it to do.' } },
      required: ['text'],
    },
  },
  {
    type: 'function', name: 'agent_status',
    description: 'Read the current agent status, active tool/activity, pending approval, and latest written reply.',
    parameters: { type: 'object', properties: {} },
  },
];

const stopTool = {
  type: 'function', name: 'stop_agent',
  description: 'Stop or cancel the coding agent’s current running turn when the user asks to stop or abort it.',
  parameters: { type: 'object', properties: {} },
};

const readReplyTool = {
  type: 'function', name: 'read_reply',
  description: 'Read the agent’s latest reply in pieces when agent_status says it is truncated. start is a character offset into the reply.',
  parameters: { type: 'object', properties: { start: { type: 'number' } } },
};

const approvalTool = {
  type: 'function', name: 'answer_approval',
  description: 'Allow or deny the agent’s pending permission request, once. Only call it after the user has clearly said, in this conversation, to approve or deny that specific request; read the request aloud first and never decide for them.',
  parameters: { type: 'object', properties: { decision: { type: 'string', enum: ['approve', 'deny'] } }, required: ['decision'] },
};

const REPLY_PIECE = 6000;

/** The message a send_to_agent call carries; models sometimes rename the argument. */
export function requestText(raw: unknown): string {
  let args: unknown = raw;
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw); } catch { return raw; }
  }
  if (typeof args === 'string') return args;
  if (!args || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  for (const key of ['text', 'request', 'message', 'task', 'prompt', 'content', 'query', 'input']) {
    if (typeof record[key] === 'string' && record[key].trim()) return record[key] as string;
  }
  const strings = Object.values(record).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
  return strings.length === 1 ? strings[0] : '';
}

export interface LiveAgentState {
  busy: boolean;
  waitingForApproval: boolean;
  reply: string;
  currentActivity?: string;
  approvalSummary?: string;
  recentContext?: string;
}

/** The computer agent's call, for the pill that shows and controls it. */
export interface ScreenVoiceView {
  active: boolean;
  /** Who the user is talking through, such as Gemini Live. */
  name: string;
  /** Listening, Speaking, Connecting… or the reason it could not start. */
  status: string;
  failed: boolean;
  /** Where in Settings the failure can be fixed. */
  settingsTab: SettingsTab | null;
  caption: string;
  watching: string;
  muted: boolean;
  pendingSend: { text: string; answer: (allow: boolean) => void } | null;
  /** Desktop caller id while the call is active (`voice:...`), for revoking grants. */
  desktopChatId?: string | null;
  toggle: () => void;
  toggleMute: () => void;
  dismiss: () => void;
}

export interface LiveVoiceSnapshot {
  phase: string;
  muted: boolean;
  pushToTalkActive: boolean;
  micLevel: number;
  error: string;
  errorTab: SettingsTab | null;
  canRestartVoice: boolean;
  caption: string;
  watching: string;
  voiceName: string;
  pendingSend: { text: string; answer: (allow: boolean) => void } | null;
  desktopChatId: string | null;
}

export interface LiveVoiceHistorySink {
  start(meta: { engine: string; model?: string; projectId?: string; projectName?: string }): string | null;
  append(id: string, role: 'user' | 'assistant', text: string): void;
  end(id: string | null): void;
}

export interface LiveVoiceControllerOptions {
  screen?: boolean;
  preview?: LiveVoiceSettings;
  historyContext?: { projectId?: string; projectName?: string };
  getAudioElement?: () => HTMLAudioElement | null;
  onSend?: (text: string) => Promise<string>;
  sendsFreely?: () => boolean;
  onStop?: () => Promise<string> | string;
  onApproval?: (decision: 'approve' | 'deny') => Promise<string> | string;
  onErrorToast?: (message: string) => void;
  history?: LiveVoiceHistorySink;
}

export interface LiveVoiceController {
  getSnapshot(): LiveVoiceSnapshot;
  getScreenView(): ScreenVoiceView;
  subscribe(listener: () => void): () => void;
  setOptions(next: Partial<Pick<LiveVoiceControllerOptions, 'preview' | 'historyContext' | 'onSend' | 'sendsFreely' | 'onStop' | 'onApproval' | 'onErrorToast'>>): void;
  setAgentState(next: LiveAgentState): void;
  setTalking(talking: boolean): void;
  toggle(): void;
  toggleMute(): void;
  dismiss(): void;
  close(): void;
  isActive(): boolean;
  dispose(): void;
}

function isComputerAgentFullAccess(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem('spacron_computer_agent') ?? 'null');
    return saved?.access !== 'ask';
  } catch {
    return true;
  }
}

const defaultHistorySink: LiveVoiceHistorySink = {
  start: (meta) => startConversationRecord(meta),
  append: (id, role, text) => appendConversationTurn(id, role, text),
  end: (id) => endConversationRecord(id),
};

let closeActiveCall: (() => void) | undefined;

export function createLiveVoiceController(initialOptions: LiveVoiceControllerOptions = {}): LiveVoiceController {
  const screen = Boolean(initialOptions.screen);
  const historySink = initialOptions.history ?? defaultHistorySink;
  let opts: LiveVoiceControllerOptions = { ...initialOptions };
  let agentState: LiveAgentState = { busy: false, waitingForApproval: false, reply: '' };
  let ownAudio: HTMLAudioElement | null = null;

  let snapshot: LiveVoiceSnapshot = {
    phase: 'idle',
    muted: false,
    pushToTalkActive: false,
    micLevel: 0,
    error: '',
    errorTab: null,
    canRestartVoice: false,
    caption: '',
    watching: '',
    voiceName: '',
    pendingSend: null,
    desktopChatId: null,
  };

  const listeners = new Set<() => void>();
  let call: { close: () => void; track?: MediaStreamTrack; announce?: (text: string) => void } | undefined;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const patch = (next: Partial<LiveVoiceSnapshot>) => {
    let changed = false;
    for (const key of Object.keys(next) as (keyof LiveVoiceSnapshot)[]) {
      if (snapshot[key] !== next[key]) { changed = true; break; }
    }
    if (!changed) return;
    snapshot = { ...snapshot, ...next };
    emit();
  };

  function resolveAudioElement(): HTMLAudioElement | null {
    const provided = opts.getAudioElement?.();
    if (provided) return provided;
    if (!ownAudio && typeof document !== 'undefined') {
      ownAudio = document.createElement('audio');
      ownAudio.autoplay = true;
    }
    return ownAudio;
  }

  async function start(): Promise<void> {
    const preview = opts.preview;
    patch({ canRestartVoice: false, error: '', errorTab: null, caption: '', micLevel: 0 });
    let settings = preview ?? getLiveVoiceSettings();
    if (screen) {
      if (!desktopToolsOffered()) {
        patch({
          error: 'Turn on Allow computer use so the agent can work in your apps.',
          errorTab: 'computer-agent',
        });
        return;
      }
      patch({ phase: 'Connecting' });
      try {
        settings = await resolveScreenVoiceSettings(settings);
      } catch (failure) {
        const picked = getScreenVoiceChoice().provider;
        patch({
          phase: 'idle',
          error: failure instanceof Error ? failure.message : String(failure),
          errorTab: !picked || liveVoiceProviders.some(({ id }) => id === picked) ? 'models' : 'computer-agent',
        });
        return;
      }
      patch({ voiceName: liveVoiceName(settings.provider) });
    } else if (!settings.model || (liveVoiceRequiresVoice(settings.provider) && !settings.voice.trim())) {
      if (!preview) {
        patch({ phase: 'Connecting' });
        const resolved = await resolveDefaultLiveVoiceSettings(settings);
        if (resolved) {
          settings = resolved;
        } else {
          patch({
            phase: 'idle',
            error: 'Choose a model and voice in Settings → Voice → Live Voice.',
          });
          return;
        }
      } else {
        patch({ error: 'Choose a model and voice in Settings → Voice → Live Voice.' });
        return;
      }
    }
    closeActiveCall?.();
    const ptt = !preview && Boolean(settings.pushToTalk);
    patch({ pushToTalkActive: ptt, muted: ptt, phase: 'Connecting' });
    const socketProvider = settings.provider === 'xai' || settings.provider === 'vercel' || settings.provider === 'google';
    let peer: RTCPeerConnection | undefined;
    try {
      if (!socketProvider) peer = new RTCPeerConnection();
    } catch {
      patch({ error: 'Live voice is unavailable in this window.', phase: 'idle' });
      return;
    }
    const channel = peer?.createDataChannel('oai-events');
    let socket: ReturnType<typeof connectVoiceSocket> | undefined;
    let meterContext: AudioContext | undefined;
    let meterRaf: number | undefined;
    let connected = false;
    let settled = !socketProvider;
    const player = resolveAudioElement();
    let closed = false;
    let stream: MediaStream | undefined;
    let responding = false;
    let speaking = false;
    let playing = false;
    let announcement = '';
    let timeout: number | undefined;
    let disconnectTimeout: number | undefined;
    let historyRecordId: string | null = null;
    let desktop: ReturnType<typeof createVoiceDesktop> | undefined;
    let answerSend: ((allow: boolean) => void) | undefined;

    const confirmSend = (text: string) => new Promise<boolean>((resolve) => {
      answerSend?.(false);
      answerSend = (allow) => {
        answerSend = undefined;
        patch({ pendingSend: null });
        resolve(allow);
      };
      patch({ pendingSend: { text, answer: answerSend } });
    });

    let pendingUserTurn = '';
    let pendingAssistantTurn = '';
    let streamingCaption = '';
    const flushUserTurn = () => {
      const text = pendingUserTurn.trim();
      pendingUserTurn = '';
      if (!text || !historyRecordId) return;
      try { historySink.append(historyRecordId, 'user', text); } catch { /* history must never break voice */ }
    };
    const flushAssistantTurn = () => {
      const text = pendingAssistantTurn.trim();
      pendingAssistantTurn = '';
      if (!text || !historyRecordId) return;
      try { historySink.append(historyRecordId, 'assistant', text); } catch { /* history must never break voice */ }
    };
    if (!preview) {
      try {
        historyRecordId = historySink.start({
          engine: settings.provider,
          model: settings.model,
          projectId: opts.historyContext?.projectId,
          projectName: opts.historyContext?.projectName,
        });
      } catch { /* history must never break voice */ }
    }
    const send = (event: object) => {
      if (socket) socket.send(event);
      else if (channel?.readyState === 'open') channel.send(JSON.stringify(event));
    };
    const flush = () => {
      if (responding || speaking || playing || !announcement || !connected) return;
      const text = announcement;
      announcement = '';
      responding = true;
      send({ type: 'response.create', response: { instructions: text } });
    };
    const startMeter = (micStream: MediaStream) => {
      if (typeof AudioContext === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
      try {
        const ctx = new AudioContext();
        if (typeof ctx.createMediaStreamSource !== 'function' || typeof ctx.createAnalyser !== 'function') {
          void ctx.close?.().catch?.(() => {});
          return;
        }
        meterContext = ctx;
        const src = ctx.createMediaStreamSource(micStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;
        src.connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let lastSent = 0;
        const sample = (now: number) => {
          if (closed) return;
          meterRaf = requestAnimationFrame(sample);
          if (now - lastSent < 70) return;
          lastSent = now;
          const trackEnabled = micStream.getAudioTracks().some((t) => t.enabled);
          if (!trackEnabled) {
            patch({ micLevel: 0 });
            return;
          }
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / data.length);
          const normalized = Math.min(1, Math.max(0, (rms - 0.01) * 5.5));
          patch({ micLevel: Math.round(normalized * 100) / 100 });
        };
        meterRaf = requestAnimationFrame(sample);
      } catch {
        // Level meter is purely visual; never block live voice if unavailable.
      }
    };

    const close = () => {
      if (closed) return;
      closed = true;
      answerSend?.(false);
      desktop?.close();
      window.clearTimeout(timeout);
      window.clearTimeout(disconnectTimeout);
      if (meterRaf !== undefined) cancelAnimationFrame(meterRaf);
      meterRaf = undefined;
      void meterContext?.close?.().catch?.(() => {});
      meterContext = undefined;
      flushUserTurn();
      flushAssistantTurn();
      try { historySink.end(historyRecordId); } catch { /* history must never break voice */ }
      historyRecordId = null;
      stream?.getTracks().forEach((track) => track.stop());
      peer?.close();
      socket?.close();
      if (player) player.srcObject = null;
      if (closeActiveCall === close) {
        closeActiveCall = undefined;
        setReadAloudSuppressed(false);
      }
      call = undefined;
      patch({
        pushToTalkActive: false,
        micLevel: 0,
        caption: '',
        phase: 'idle',
        desktopChatId: null,
      });
    };

    const fail = (message: string, canRestart = false) => {
      if (closed) return;
      close();
      forgetScreenVoiceModels();
      patch({ error: message, canRestartVoice: canRestart });
    };

    closeActiveCall = close;
    setReadAloudSuppressed(true);
    call = { close, announce: (message) => { announcement = message; flush(); } };
    timeout = window.setTimeout(() => fail('Live voice could not connect.'), 60000);

    if (peer) peer.ontrack = ({ track, streams }) => {
      if (player) {
        player.srcObject = streams[0] ?? new MediaStream([track]);
        void player.play().catch(() => fail('Live voice could not play audio.'));
      }
    };
    if (peer) peer.onconnectionstatechange = () => {
      window.clearTimeout(disconnectTimeout);
      if (peer?.connectionState === 'failed') fail('Live voice connection lost.');
      if (peer?.connectionState === 'disconnected') {
        disconnectTimeout = window.setTimeout(() => fail('Live voice connection lost.'), 15000);
      }
    };

    const onOpen = () => {
      connected = true;
      window.clearTimeout(timeout);
      patch({ phase: preview ? 'Playing sample' : 'Listening' });
      if (preview) {
        timeout = window.setTimeout(() => fail('The provider did not finish playing the voice sample.'), 30000);
        send({ type: 'response.create', response: { instructions: 'Say this exact sample aloud and then stop: Hello, this is your Spacron live voice. I am ready when you are.' } });
      } else {
        if (screen && desktop && hasVision && isComputerAgentFullAccess()) {
          void desktop.startWatchingActive();
        }
        flush();
      }
    };

    let inToolCall = false;
    const pendingRealtimeImages: string[] = [];
    const sendRealtimeImage = (data: string): boolean => {
      if (channel) {
        if (channel.readyState !== 'open') return false;
        send({
          type: 'conversation.item.create',
          item: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${data}` }],
          },
        });
        return true;
      }
      return socket?.sendImage(data) ?? false;
    };

    const onEvent = async (event: Record<string, any>) => {
      if (closed || !event) return;
      if (event.type === 'connection.reconnecting') {
        connected = false;
        patch({ phase: 'Reconnecting' });
        return;
      }
      if (event.type === 'connection.resumed') {
        connected = true;
        patch({ phase: playing ? 'Speaking' : 'Listening' });
        flush();
        return;
      }
      if (event.type === 'tool_calls.cancelled') {
        desktop?.cancel(event.ids);
        return;
      }
      if (event?.type === 'conversation.item.input_audio_transcription.completed' && typeof event.transcript === 'string') {
        if (settings.provider === 'google') {
          pendingUserTurn += event.transcript;
        } else {
          pendingUserTurn = event.transcript;
        }
        const heard = pendingUserTurn.trim();
        if (heard && !preview && !streamingCaption) patch({ caption: `You: ${heard}` });
        if (settings.provider !== 'google') flushUserTurn();
      }
      if (
        (event?.type === 'response.output_audio_transcript.delta' || event?.type === 'response.audio_transcript.delta')
        && typeof event.delta === 'string'
      ) {
        flushUserTurn();
        streamingCaption += event.delta;
        if (!preview) patch({ caption: streamingCaption });
        pendingAssistantTurn = streamingCaption;
      }
      if (
        (event?.type === 'response.output_audio_transcript.done' || event?.type === 'response.audio_transcript.done')
        && typeof event.transcript === 'string'
      ) {
        flushUserTurn();
        streamingCaption = event.transcript;
        if (!preview) patch({ caption: event.transcript });
        pendingAssistantTurn = event.transcript;
      }
      if (event.type === 'response.created') {
        flushUserTurn();
        streamingCaption = '';
        responding = true;
      }
      if (event.type === 'session.updated' || event.type === 'response.created' || event.type === 'input_audio_buffer.speech_started') settled = true;
      if (event.type === 'input_audio_buffer.speech_started') speaking = true;
      if (event.type === 'input_audio_buffer.speech_stopped') speaking = false;
      if (event.type === 'output_audio_buffer.started') {
        flushUserTurn();
        playing = true;
        patch({ phase: 'Speaking' });
      }
      if (event.type === 'output_audio_buffer.stopped' || event.type === 'output_audio_buffer.cleared') {
        flushAssistantTurn();
        if (event.type === 'output_audio_buffer.cleared') streamingCaption = '';
        if (preview) { close(); return; }
        playing = false;
        patch({ phase: 'Listening' });
        flush();
      }
      if (event.type === 'error' && event.error?.code === 'conversation_already_has_active_response') return;
      if (event.type === 'error' && settled && !preview) {
        console.warn('Live voice provider error:', event.error?.message ?? event.error);
        if (!playing) responding = false;
        return;
      }
      if (event.type === 'error') {
        fail('The realtime provider reported an error.');
        return;
      }
      if (event.type !== 'response.done') return;
      flushAssistantTurn();
      streamingCaption = '';
      if (event.response?.status === 'failed' && !preview) {
        const why = event.response.status_details?.error?.message;
        patch({ caption: `The voice service could not answer${why ? `: ${why}` : ''}. Please say it again.` });
      }
      const calls = event.response?.status === 'completed'
        ? (event.response.output ?? []).filter((item: { type: string }) => item.type === 'function_call')
        : [];
      inToolCall = calls.length > 0;
      try {
        for (const item of calls) {
          let result: unknown;
          try {
            if (item.name === 'agent_status') {
              const { recentContext: _ignored, reply, ...liveStatus } = agentState;
              const clipped = reply.length > REPLY_PIECE;
              result = { ...liveStatus, reply: clipped ? reply.slice(-REPLY_PIECE) : reply, ...(clipped ? {
                replyTruncated: true, replyChars: reply.length,
                note: `Only the last ${REPLY_PIECE} characters are shown. Call read_reply with start to read earlier parts.`,
              } : {}) };
            } else if (item.name === 'read_reply') {
              const { reply } = agentState;
              const args = item.arguments ? JSON.parse(item.arguments) : {};
              const startOffset = Math.max(0, Math.min(reply.length, Math.floor(Number(args.start) || 0)));
              result = { text: reply.slice(startOffset, startOffset + REPLY_PIECE), start: startOffset, replyChars: reply.length, more: startOffset + REPLY_PIECE < reply.length };
            } else if (item.name === 'answer_approval' && opts.onApproval) {
              const { decision } = JSON.parse(item.arguments);
              if (decision !== 'approve' && decision !== 'deny') throw new Error('decision must be approve or deny.');
              if (closed) return;
              if (decision === 'approve' && desktop?.tainted()) {
                throw new Error('This call has seen a window on the computer, so the user must approve this in the chat themselves.');
              }
              result = await opts.onApproval(decision);
            } else if (item.name === 'send_to_agent' && opts.onSend) {
              const text = requestText(item.arguments);
              if (!text.trim()) throw new Error('The voice model sent an empty request. Ask the user to repeat what they want sent.');
              if (closed) return;
              if (desktop?.tainted() && !opts.sendsFreely?.() && !(await confirmSend(text.trim()))) {
                if (closed) return;
                result = { sent: false, note: 'The user chose not to send this.' };
              } else {
                await desktop?.yieldControl();
                if (closed) return;
                result = await opts.onSend(text.trim());
              }
            } else if (item.name === 'stop_agent' && opts.onStop) {
              if (closed) return;
              result = await opts.onStop();
            } else if (desktop && isVoiceDesktopTool(item.name)) {
              result = await desktop.call(item.call_id, item.name, item.arguments ? JSON.parse(item.arguments) : {});
            } else throw new Error('Unknown voice action.');
          } catch (failure) {
            const reason = failure instanceof Error ? failure.message : String(failure);
            console.error(`Live voice action ${item.name} failed:`, failure);
            if (!isVoiceDesktopTool(item.name)) {
              opts.onErrorToast?.(`Live voice could not ${item.name === 'send_to_agent' ? 'send to the agent' : `run ${item.name}`}: ${reason}`);
            }
            result = { error: reason };
          }
          send({ type: 'conversation.item.create', item: {
            type: 'function_call_output', call_id: item.call_id, output: JSON.stringify(result),
          } });
        }
      } finally {
        inToolCall = false;
        for (const image of pendingRealtimeImages.splice(0)) sendRealtimeImage(image);
      }
      responding = calls.length > 0 && !speaking;
      if (responding) send({ type: 'response.create' });
      else flush();
    };

    if (channel) {
      channel.onclose = () => fail('Live voice connection closed.');
      channel.onopen = onOpen;
      channel.onmessage = ({ data }) => {
        try { void onEvent(JSON.parse(data)); } catch { /* ignore malformed events */ }
      };
    }

    const hasVision = settings.voiceVision ?? (settings.provider === 'google' || settings.provider === 'openai');
    const wantsDesktop = !preview && Boolean(settings.desktopControl);
    if (wantsDesktop && desktopToolsOffered()) {
      desktop = createVoiceDesktop({
        sendImage: (data) => {
          if (settings.provider === 'google') return socket?.sendImage(data) ?? false;
          if (channel && channel.readyState !== 'open') return false;
          if (inToolCall) { pendingRealtimeImages.push(data); return true; }
          return sendRealtimeImage(data);
        },
        onWatch: (title) => patch({ watching: title }),
        continuous: settings.provider === 'google',
        vision: hasVision,
        chatIdPrefix: screen ? 'voice:dash:' : 'voice:',
      });
      patch({ desktopChatId: desktop.chatId });
    }
    const screenControlMode = screen
      ? (!opts.onSend ? 'direct' : (settings.voiceControlMode ?? getScreenVoiceControlMode()))
      : 'direct';
    const desktopToolList = desktop ? voiceDesktopToolsFor(hasVision, screenControlMode === 'direct') : [];
    const activeTools = preview ? [] : screen ? [...desktopToolList, ...(opts.onSend ? [handOffTool, baseTools[1], readReplyTool] : [])] : [
      ...desktopToolList,
      ...baseTools, readReplyTool,
      ...(opts.onStop ? [stopTool] : []),
      ...(opts.onApproval ? [approvalTool] : []),
    ];
    try {
      const contextSnippet = !preview && agentState.recentContext?.trim()
        ? `\n\nRecent conversation context (for orientation; call agent_status for latest progress):\n${agentState.recentContext.trim().slice(-2400)}`
        : '';
      const instructions = preview
        ? 'You are playing a voice sample.'
        : screen ? (desktop ? (name: string, skip?: boolean) => screenVoiceInstructions(name, skip, hasVision, screenControlMode) : handOffVoiceInstructions)(getComputerAgentName(), getComputerAgentAccess().skipConfirm)
        : `You are the live voice interface for the coding agent in this chat. When asked to do or change work, call send_to_agent with the request. Use agent_status for progress, active tool activity, and results.${opts.onStop ? ' Call stop_agent when the user asks to stop or cancel a running turn.' : ''} Never claim work is done without checking. Keep replies short and conversational.${quickTalk} When the agent has a pending permission request, read it to the user and call answer_approval only after they clearly say approve or deny; a question the agent asks must be answered by the user in chat. If agent_status says the reply is truncated, use read_reply for the rest.${desktop ? voiceDesktopInstructions : wantsDesktop ? ' You cannot see or use the computer’s windows now: if asked to, tell the user to turn on Allow computer use in Settings, Agents, and start a new call.' : ''}${contextSnippet}`;
      if (!preview) {
        const audioConstraints: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(settings.deviceId ? { deviceId: { ideal: settings.deviceId } } : {}),
        };
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        if (closed) { stream.getTracks().forEach((track) => track.stop()); return; }
        const track = stream.getAudioTracks()[0];
        if (ptt && track) track.enabled = false;
        track.onended = () => fail('The microphone was disconnected. Check it and start again.', true);
        call!.track = track;
        peer?.addTrack(track, stream);
        startMeter(stream);
      }
      if (!peer) {
        socket = connectVoiceSocket({
          settings, instructions, tools: activeTools, stream,
          onOpen, onEvent: (event) => void onEvent(event), onError: fail,
        });
        return;
      }
      if (preview) peer.addTransceiver('audio', { direction: 'recvonly' });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (closed) return;
      const answer = await invoke<string>('openai_realtime_connect', {
        offerSdp: peer.localDescription?.sdp, model: settings.model, voice: settings.voice.trim(),
        provider: settings.provider, tools: activeTools, vocabulary: preview ? [] : liveVoiceVocabulary(),
        instructions,
      });
      if (!closed) await peer.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (failure) {
      window.clearTimeout(timeout);
      fail(typeof failure === 'string' ? failure : String(failure));
    }
  }

  const toggle = () => (snapshot.phase !== 'idle' ? call?.close() : void start());
  const toggleMute = () => {
    const track = call?.track;
    if (track) {
      const nextMuted = !snapshot.muted;
      track.enabled = !nextMuted;
      patch({ muted: nextMuted });
    }
  };
  const dismiss = () => patch({ error: '', errorTab: null, canRestartVoice: false });

  function getScreenView(): ScreenVoiceView {
    const active = snapshot.phase !== 'idle';
    const micLive = snapshot.phase === 'Listening' || snapshot.phase === 'Speaking';
    const status = snapshot.error || (active
      ? (snapshot.muted && micLive ? (snapshot.pushToTalkActive ? 'Hold Space to talk' : 'Mic muted') : snapshot.phase)
      : '');
    return {
      active,
      name: snapshot.voiceName,
      status,
      failed: Boolean(snapshot.error),
      settingsTab: snapshot.errorTab,
      caption: snapshot.caption,
      watching: snapshot.watching,
      muted: snapshot.muted,
      pendingSend: snapshot.pendingSend,
      desktopChatId: snapshot.desktopChatId,
      toggle,
      toggleMute,
      dismiss,
    };
  }

  return {
    getSnapshot: () => snapshot,
    getScreenView,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setOptions(next) {
      opts = { ...opts, ...next };
    },
    setAgentState(next) {
      const before = agentState;
      agentState = next;
      if (!before.waitingForApproval && next.waitingForApproval) {
        const detail = next.approvalSummary ? ` (${next.approvalSummary})` : '';
        call?.announce?.(`The agent needs input${detail}. Ask the user to ${screen ? 'answer it on the small bar on their screen' : 'review the prompt in chat'}.`);
      } else if (before.busy && !next.busy && next.reply && before.reply !== next.reply) {
        call?.announce?.('The agent finished. Briefly summarize the latest reply using agent_status.');
      } else if (before.busy && !next.busy) {
        call?.announce?.('The agent stopped working. Check agent_status before describing the result.');
      }
    },
    setTalking(talking) {
      const track = call?.track;
      if (!track) return;
      track.enabled = talking;
      patch({ muted: !talking });
    },
    toggle,
    toggleMute,
    dismiss,
    close: () => call?.close(),
    isActive: () => Boolean(call),
    dispose() {
      call?.close();
      listeners.clear();
      if (ownAudio) {
        ownAudio.srcObject = null;
        ownAudio = null;
      }
    },
  };
}
