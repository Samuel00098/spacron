import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import {
  getLiveVoiceSettings,
  liveVoiceRequiresVoice,
  resolveDefaultLiveVoiceSettings,
  type LiveVoiceSettings,
} from '$lib/services/live-voice-settings';
import { connectVoiceSocket } from '$lib/services/live-voice-socket';
import { setReadAloudSuppressed } from '$lib/services/read-aloud';
import { appendConversationTurn, endConversationRecord, startConversationRecord } from '$lib/stores/voiceHistory';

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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

let closeActiveCall: (() => void) | undefined;

export default function LiveAgentVoice({
  disabled,
  beside,
  below,
  agentState = { busy: false, waitingForApproval: false, reply: '' },
  onSend,
  onApproval,
  onStop,
  preview,
  historyContext,
}: {
  disabled: boolean;
  /** Extra control shown next to the Live Voice button (for example a dictation mic). */
  beside?: ReactNode;
  /** Shown right under the Live Voice button (for example a dictation note). */
  below?: ReactNode;
  agentState?: LiveAgentState;
  onSend?: (text: string) => Promise<string>;
  onStop?: () => Promise<string> | string;
  onApproval?: (decision: 'approve' | 'deny') => Promise<string> | string;
  preview?: LiveVoiceSettings;
  historyContext?: { projectId?: string; projectName?: string };
}) {
  const [phase, setPhase] = useState('idle');
  const [muted, setMuted] = useState(false);
  const [pushToTalkActive, setPushToTalkActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [error, setError] = useState('');
  const [canRestartVoice, setCanRestartVoice] = useState(false);
  const [caption, setCaption] = useState('');
  const call = useRef<{ close: () => void; track?: MediaStreamTrack; announce?: (text: string) => void } | undefined>(undefined);
  const audio = useRef<HTMLAudioElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ agentState, onSend, onStop, onApproval });
  latest.current = { agentState, onSend, onStop, onApproval };

  useEffect(() => {
    const el = captionRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [caption]);

  // Leaving the chat ends a live call (the microphone must not stay open out of
  // sight), so say so; otherwise coming back to a silent voice looks like a crash.
  useEffect(() => () => {
    if (!call.current) return;
    call.current.close();
    showToast('Live Voice ended because you left the chat. Start it again when you are back.', 'info', 5000);
  }, []);
  useEffect(() => { if (disabled) call.current?.close(); }, [disabled]);

  // Push-to-talk: hold Spacebar (when not focused in an input) to unmute while in a live call.
  useEffect(() => {
    if (!pushToTalkActive || phase === 'idle' || phase === 'Connecting') return;
    const setTalking = (talking: boolean) => {
      const track = call.current?.track;
      if (!track) return;
      track.enabled = talking;
      setMuted(!talking);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      setTalking(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      setTalking(false);
    };
    const onBlur = () => setTalking(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [pushToTalkActive, phase]);

  const previous = useRef(agentState);
  useEffect(() => {
    const before = previous.current;
    previous.current = agentState;
    if (!before.waitingForApproval && agentState.waitingForApproval) {
      const detail = agentState.approvalSummary ? ` (${agentState.approvalSummary})` : '';
      call.current?.announce?.(`The agent needs input${detail}. Ask the user to review the prompt in chat.`);
    } else if (before.busy && !agentState.busy && agentState.reply && before.reply !== agentState.reply) {
      call.current?.announce?.('The agent finished. Briefly summarize the latest reply using agent_status.');
    } else if (before.busy && !agentState.busy) {
      call.current?.announce?.('The agent stopped working. Check agent_status before describing the result.');
    }
  }, [agentState]);

  async function start() {
    setCanRestartVoice(false);
    setError('');
    setCaption('');
    setMicLevel(0);
    let settings = preview ?? getLiveVoiceSettings();
    if (!settings.model || (liveVoiceRequiresVoice(settings.provider) && !settings.voice.trim())) {
      if (!preview) {
        setPhase('Connecting');
        const resolved = await resolveDefaultLiveVoiceSettings(settings);
        if (resolved) {
          settings = resolved;
        } else {
          setPhase('idle');
          setError('Choose a model and voice in Settings → Voice → Live Voice.');
          return;
        }
      } else {
        setError('Choose a model and voice in Settings → Voice → Live Voice.');
        return;
      }
    }
    closeActiveCall?.();
    const ptt = !preview && Boolean(settings.pushToTalk);
    setPushToTalkActive(ptt);
    setMuted(ptt);
    setPhase('Connecting');
    const socketProvider = settings.provider === 'xai' || settings.provider === 'vercel' || settings.provider === 'google';
    let peer: RTCPeerConnection | undefined;
    try {
      if (!socketProvider) peer = new RTCPeerConnection();
    } catch {
      setError('Live voice is unavailable in this window.');
      setPhase('idle');
      return;
    }
    const channel = peer?.createDataChannel('oai-events');
    let socket: ReturnType<typeof connectVoiceSocket> | undefined;
    let meterContext: AudioContext | undefined;
    let meterRaf: number | undefined;
    let connected = false;
    const player = audio.current;
    let closed = false;
    let stream: MediaStream | undefined;
    let responding = false;
    let speaking = false;
    let playing = false;
    let announcement = '';
    let timeout: number | undefined;
    let disconnectTimeout: number | undefined;
    let historyRecordId: string | null = null;
    let pendingUserTurn = '';
    let pendingAssistantTurn = '';
    let streamingCaption = '';
    const flushUserTurn = () => {
      const text = pendingUserTurn.trim();
      pendingUserTurn = '';
      if (!text || !historyRecordId) return;
      try { appendConversationTurn(historyRecordId, 'user', text); } catch { /* history must never break voice */ }
    };
    const flushAssistantTurn = () => {
      const text = pendingAssistantTurn.trim();
      pendingAssistantTurn = '';
      if (!text || !historyRecordId) return;
      try { appendConversationTurn(historyRecordId, 'assistant', text); } catch { /* history must never break voice */ }
    };
    if (!preview) {
      try {
        historyRecordId = startConversationRecord({
          engine: settings.provider,
          model: settings.model,
          projectId: historyContext?.projectId,
          projectName: historyContext?.projectName,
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
            setMicLevel((prev) => (prev === 0 ? 0 : 0));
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
          setMicLevel(Math.round(normalized * 100) / 100);
        };
        meterRaf = requestAnimationFrame(sample);
      } catch {
        // Level meter is purely visual; never block live voice if unavailable.
      }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(timeout);
      window.clearTimeout(disconnectTimeout);
      if (meterRaf !== undefined) cancelAnimationFrame(meterRaf);
      meterRaf = undefined;
      void meterContext?.close?.().catch?.(() => {});
      meterContext = undefined;
      flushUserTurn();
      flushAssistantTurn();
      try { endConversationRecord(historyRecordId); } catch { /* history must never break voice */ }
      historyRecordId = null;
      stream?.getTracks().forEach((track) => track.stop());
      peer?.close();
      socket?.close();
      if (player) player.srcObject = null;
      if (closeActiveCall === close) {
        closeActiveCall = undefined;
        setReadAloudSuppressed(false);
      }
      call.current = undefined;
      setPushToTalkActive(false);
      setMicLevel(0);
      setCaption('');
      setPhase('idle');
    };
    const fail = (message: string, canRestart = false) => {
      if (closed) return;
      close();
      setError(message);
      setCanRestartVoice(canRestart);
    };
    closeActiveCall = close;
    setReadAloudSuppressed(true);
    call.current = { close, announce: (message) => { announcement = message; flush(); } };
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
      setPhase(preview ? 'Playing sample' : 'Listening');
      if (preview) {
        timeout = window.setTimeout(() => fail('The provider did not finish playing the voice sample.'), 30000);
        send({ type: 'response.create', response: { instructions: 'Say this exact sample aloud and then stop: Hello, this is your Spacron live voice. I am ready when you are.' } });
      } else flush();
    };
    const onEvent = async (event: Record<string, any>) => {
      if (closed || !event) return;
      if (event.type === 'connection.reconnecting') {
        connected = false;
        setPhase('Reconnecting');
        return;
      }
      if (event.type === 'connection.resumed') {
        connected = true;
        setPhase(playing ? 'Speaking' : 'Listening');
        flush();
        return;
      }
      if (event?.type === 'conversation.item.input_audio_transcription.completed' && typeof event.transcript === 'string') {
        if (settings.provider === 'google') {
          pendingUserTurn += event.transcript;
        } else {
          pendingUserTurn = event.transcript;
          flushUserTurn();
        }
      }
      if (
        (event?.type === 'response.output_audio_transcript.delta' || event?.type === 'response.audio_transcript.delta')
        && typeof event.delta === 'string'
      ) {
        flushUserTurn();
        streamingCaption += event.delta;
        if (!preview) setCaption(streamingCaption);
        pendingAssistantTurn = streamingCaption;
      }
      if (
        (event?.type === 'response.output_audio_transcript.done' || event?.type === 'response.audio_transcript.done')
        && typeof event.transcript === 'string'
      ) {
        flushUserTurn();
        streamingCaption = event.transcript;
        if (!preview) setCaption(event.transcript);
        pendingAssistantTurn = event.transcript;
      }
      if (event.type === 'response.created') {
        flushUserTurn();
        streamingCaption = '';
        responding = true;
      }
      if (event.type === 'input_audio_buffer.speech_started') speaking = true;
      if (event.type === 'input_audio_buffer.speech_stopped') speaking = false;
      if (event.type === 'output_audio_buffer.started') {
        flushUserTurn();
        playing = true;
        setPhase('Speaking');
      }
      if (event.type === 'output_audio_buffer.stopped' || event.type === 'output_audio_buffer.cleared') {
        flushAssistantTurn();
        if (event.type === 'output_audio_buffer.cleared') streamingCaption = '';
        if (preview) { close(); return; }
        playing = false;
        setPhase('Listening');
        flush();
      }
      if (event.type === 'error' && event.error?.code === 'conversation_already_has_active_response') return;
      if (event.type === 'error') {
        fail('The realtime provider reported an error.');
        return;
      }
      if (event.type !== 'response.done') return;
      flushAssistantTurn();
      streamingCaption = '';
      const calls = event.response?.status === 'completed'
        ? (event.response.output ?? []).filter((item: { type: string }) => item.type === 'function_call')
        : [];
      for (const item of calls) {
        let result: unknown;
        try {
          if (item.name === 'agent_status') {
            const { recentContext: _ignored, reply, ...liveStatus } = latest.current.agentState;
            const clipped = reply.length > REPLY_PIECE;
            result = { ...liveStatus, reply: clipped ? reply.slice(-REPLY_PIECE) : reply, ...(clipped ? {
              replyTruncated: true, replyChars: reply.length,
              note: `Only the last ${REPLY_PIECE} characters are shown. Call read_reply with start to read earlier parts.`,
            } : {}) };
          } else if (item.name === 'read_reply') {
            const { reply } = latest.current.agentState;
            const args = item.arguments ? JSON.parse(item.arguments) : {};
            const start = Math.max(0, Math.min(reply.length, Math.floor(Number(args.start) || 0)));
            result = { text: reply.slice(start, start + REPLY_PIECE), start, replyChars: reply.length, more: start + REPLY_PIECE < reply.length };
          } else if (item.name === 'answer_approval' && latest.current.onApproval) {
            const { decision } = JSON.parse(item.arguments);
            if (decision !== 'approve' && decision !== 'deny') throw new Error('decision must be approve or deny.');
            if (closed) return;
            result = await latest.current.onApproval(decision);
          } else if (item.name === 'send_to_agent' && latest.current.onSend) {
            const text = requestText(item.arguments);
            if (!text.trim()) throw new Error('The voice model sent an empty request. Ask the user to repeat what they want sent.');
            if (closed) return;
            result = await latest.current.onSend(text.trim());
          } else if (item.name === 'stop_agent' && latest.current.onStop) {
            if (closed) return;
            result = await latest.current.onStop();
          } else throw new Error('Unknown voice action.');
        } catch (failure) {
          // The model only says "trouble connecting"; show the real reason.
          const reason = failure instanceof Error ? failure.message : String(failure);
          console.error(`Live voice action ${item.name} failed:`, failure);
          showToast(`Live voice could not ${item.name === 'send_to_agent' ? 'send to the agent' : `run ${item.name}`}: ${reason}`, 'error', 10000);
          result = { error: reason };
        }
        send({ type: 'conversation.item.create', item: {
          type: 'function_call_output', call_id: item.call_id, output: JSON.stringify(result),
        } });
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
    const activeTools = preview ? [] : [
      ...baseTools, readReplyTool,
      ...(latest.current.onStop ? [stopTool] : []),
      ...(latest.current.onApproval ? [approvalTool] : []),
    ];
    try {
      const contextSnippet = !preview && latest.current.agentState.recentContext?.trim()
        ? `\n\nRecent conversation context (for orientation; call agent_status for latest progress):\n${latest.current.agentState.recentContext.trim().slice(-2400)}`
        : '';
      const instructions = preview
        ? 'You are playing a voice sample.'
        : `You are the live voice interface for the coding agent in this chat. When asked to do or change work, call send_to_agent with the request. Use agent_status for progress, active tool activity, and results.${latest.current.onStop ? ' Call stop_agent when the user asks to stop or cancel a running turn.' : ''} Never claim work is done without checking. Keep replies short and conversational. When the agent has a pending permission request, read it to the user and call answer_approval only after they clearly say approve or deny; a question the agent asks must be answered by the user in chat. If agent_status says the reply is truncated, use read_reply for the rest.${contextSnippet}`;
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
        call.current!.track = track;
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
        provider: settings.provider, tools: activeTools,
        instructions,
      });
      if (!closed) await peer.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (failure) {
      window.clearTimeout(timeout);
      fail(typeof failure === 'string' ? failure : String(failure));
    }
  }

  const active = phase !== 'idle';
  const label = active ? 'End voice' : 'Live voice';
  const toggle = () => active ? call.current?.close() : void start();
  const micLive = phase === 'Listening' || phase === 'Speaking';
  const status = error || (active
    ? (muted && micLive ? (pushToTalkActive ? 'Hold Space to talk' : 'Mic muted') : phase)
    : '');

  if (preview) return <div className="settings-live-voice-test">
    <audio ref={audio} autoPlay />
    <button type="button" className="settings-secondary" disabled={disabled && !active} onClick={toggle}>
      {active ? 'Stop voice test' : 'Play voice test'}
    </button>
    <span role="status">{status}</span>
  </div>;

  const muteLabel = muted ? 'Unmute microphone' : 'Mute microphone';
  const barHeights = phase === 'Speaking'
    ? [0.45, 0.85, 0.65, 0.9]
    : [
        Math.max(0.22, micLevel * 0.65),
        Math.max(0.26, micLevel * 1.0),
        Math.max(0.24, micLevel * 0.8),
        Math.max(0.2, micLevel * 0.55),
      ];

  const liveButton = (
    <button type="button" className={`terminal-chat-icon-btn${active ? ' active' : ''}`}
      title={label} aria-label={label} disabled={disabled && !active} onClick={toggle}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4" />
      </svg>
    </button>
  );

  return <>
    <audio ref={audio} autoPlay />
    {beside ? <span className="terminal-chat-live-voice-buttons">{beside}{liveButton}</span> : liveButton}
    {below}
    {(status || caption || active) && (
      <div className={`terminal-chat-live-voice-feedback${error ? ' has-error' : ''}`}>
        {active && <button type="button" className={`terminal-chat-icon-btn terminal-chat-live-voice-mute${muted ? ' active' : ''}`}
          title={muteLabel} aria-label={muteLabel} aria-pressed={muted} disabled={phase === 'Connecting'}
          onClick={() => {
            const track = call.current?.track;
            if (track) { track.enabled = muted; setMuted(!muted); }
          }}>
          {muted ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="2" y1="2" x2="22" y2="22" />
              <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
              <path d="M5 10v2a7 7 0 0 0 12 5" />
              <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
              <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          )}
        </button>}
        {micLive && (!muted || phase === 'Speaking') && (
          <span
            className={`terminal-chat-live-voice-meter${phase === 'Speaking' ? ' is-speaking' : ''}`}
            aria-hidden="true"
          >
            {barHeights.map((h, i) => (
              <span key={i} style={{ transform: `scaleY(${h.toFixed(2)})` }} />
            ))}
          </span>
        )}
        <span role="status">
          {micLive && !muted && (
            <span className="terminal-chat-live-voice-recording-dot" aria-label="Microphone live" role="img" />
          )}
          {status}
        </span>
        {canRestartVoice && !active && (
          <button type="button" className="settings-secondary" disabled={disabled} onClick={toggle}>
            Start fresh voice session
          </button>
        )}
        {caption && <div ref={captionRef} className="terminal-chat-live-voice-caption">{caption}</div>}
      </div>
    )}
  </>;
}
