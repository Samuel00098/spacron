import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getLiveVoiceSettings, liveVoiceRequiresVoice, type LiveVoiceSettings } from '$lib/services/live-voice-settings';
import { connectVoiceSocket } from '$lib/services/live-voice-socket';
import { setReadAloudSuppressed } from '$lib/services/read-aloud';
import { appendConversationTurn, endConversationRecord, startConversationRecord } from '$lib/stores/voiceHistory';

const tools = [
  {
    type: 'function', name: 'send_to_agent',
    description: 'Send a task or follow-up to the coding agent in this chat.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    type: 'function', name: 'agent_status',
    description: 'Read the current agent status and latest written reply.',
    parameters: { type: 'object', properties: {} },
  },
];

let closeActiveCall: (() => void) | undefined;

export default function LiveAgentVoice({ disabled, agentState = { busy: false, waitingForApproval: false, reply: '' }, onSend, preview, historyContext }: {
  disabled: boolean;
  agentState?: { busy: boolean; waitingForApproval: boolean; reply: string };
  onSend?: (text: string) => Promise<string>;
  preview?: LiveVoiceSettings;
  historyContext?: { projectId?: string; projectName?: string };
}) {
  const [phase, setPhase] = useState('idle');
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState('');
  const [canRestartVoice, setCanRestartVoice] = useState(false);
  const [caption, setCaption] = useState('');
  const call = useRef<{ close: () => void; track?: MediaStreamTrack; announce?: (text: string) => void } | undefined>(undefined);
  const audio = useRef<HTMLAudioElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ agentState, onSend });
  latest.current = { agentState, onSend };

  useEffect(() => {
    const el = captionRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [caption]);

  useEffect(() => () => call.current?.close(), []);
  useEffect(() => { if (disabled) call.current?.close(); }, [disabled]);
  const previous = useRef(agentState);
  useEffect(() => {
    const before = previous.current;
    previous.current = agentState;
    if (!before.waitingForApproval && agentState.waitingForApproval) {
      call.current?.announce?.('The agent needs input. Ask the user to review the prompt in chat.');
    } else if (before.busy && !agentState.busy && agentState.reply && before.reply !== agentState.reply) {
      call.current?.announce?.('The agent finished. Briefly summarize the latest reply using agent_status.');
    } else if (before.busy && !agentState.busy) {
      call.current?.announce?.('The agent stopped working. Check agent_status before describing the result.');
    }
  }, [agentState]);

  async function start() {
    setCanRestartVoice(false);
    const settings = preview ?? getLiveVoiceSettings();
    if (!settings.model || (liveVoiceRequiresVoice(settings.provider) && !settings.voice.trim())) {
      setError('Choose a model and voice in Settings → Voice → Live Voice.');
      return;
    }
    closeActiveCall?.();
    setError('');
    setCaption('');
    setMuted(false);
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
    const close = () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(timeout);
      window.clearTimeout(disconnectTimeout);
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
      if (event?.type === 'response.output_audio_transcript.done' && typeof event.transcript === 'string') {
        flushUserTurn();
        setCaption(event.transcript);
        pendingAssistantTurn = event.transcript;
      }
      if (event.type === 'response.created') {
        flushUserTurn();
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
      const calls = event.response?.status === 'completed'
        ? (event.response.output ?? []).filter((item: { type: string }) => item.type === 'function_call')
        : [];
      for (const item of calls) {
        let result: unknown;
        try {
          if (item.name === 'agent_status') result = latest.current.agentState;
          else if (item.name === 'send_to_agent' && latest.current.onSend) {
            const { text } = JSON.parse(item.arguments);
            if (typeof text !== 'string' || !text.trim()) throw new Error('A request is required.');
            if (closed) return;
            result = await latest.current.onSend(text.trim());
          } else throw new Error('Unknown voice action.');
        } catch (failure) {
          result = { error: String(failure) };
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
    try {
      const instructions = preview ? 'You are playing a voice sample.' : 'You are the live voice interface for the coding agent in this chat. When asked to do or change work, call send_to_agent with the request. Use agent_status for progress and results. Never claim work is done without checking. Keep replies short. Approval decisions must be handled by the user in chat.';
      if (!preview) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
        if (closed) { stream.getTracks().forEach((track) => track.stop()); return; }
        const track = stream.getAudioTracks()[0];
        call.current!.track = track;
        peer?.addTrack(track, stream);
      }
      if (!peer) {
        socket = connectVoiceSocket({
          settings, instructions, tools: preview ? [] : tools, stream,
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
        provider: settings.provider, tools: preview ? [] : tools,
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
  const status = error || (active ? muted && micLive ? 'Mic muted' : phase : '');

  if (preview) return <div className="settings-live-voice-test">
    <audio ref={audio} autoPlay />
    <button type="button" className="settings-secondary" disabled={disabled && !active} onClick={toggle}>
      {active ? 'Stop voice test' : 'Play voice test'}
    </button>
    <span role="status">{status}</span>
  </div>;

  const muteLabel = muted ? 'Unmute microphone' : 'Mute microphone';
  return <>
    <audio ref={audio} autoPlay />
    <button type="button" className={`terminal-chat-icon-btn${active ? ' active' : ''}`}
      title={label} aria-label={label} disabled={disabled && !active} onClick={toggle}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4" />
      </svg>
    </button>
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
