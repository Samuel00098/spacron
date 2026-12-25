import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { showToast } from '$lib/stores/notification';
import type { LiveVoiceSettings } from '$lib/services/live-voice-settings';
import {
  createLiveVoiceController,
  requestText,
  type LiveAgentState,
  type LiveVoiceController,
  type ScreenVoiceView,
} from '$lib/services/live-voice-session';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog';

export { requestText, type LiveAgentState, type ScreenVoiceView };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export default function LiveAgentVoice({
  disabled,
  beside,
  below,
  agentState = { busy: false, waitingForApproval: false, reply: '' },
  onSend,
  sendsFreely,
  onApproval,
  onStop,
  preview,
  onScreenView,
  historyContext,
}: {
  disabled: boolean;
  /** Extra control shown next to the Live Voice button (for example a dictation mic). */
  beside?: ReactNode;
  /** Shown right under the Live Voice button (for example a dictation note). */
  below?: ReactNode;
  agentState?: LiveAgentState;
  onSend?: (text: string) => Promise<string>;
  /** Whether `onSend` may go ahead unasked after the call has seen a window. */
  sendsFreely?: () => boolean;
  onStop?: () => Promise<string> | string;
  onApproval?: (decision: 'approve' | 'deny') => Promise<string> | string;
  preview?: LiveVoiceSettings;
  /**
   * Makes this the computer agent's call, which gives work to the picked agent
   * (and with Gemini Live uses windows itself). Whoever gets these views shows
   * and controls it; nothing is drawn here.
   */
  onScreenView?: (view: ScreenVoiceView) => void;
  historyContext?: { projectId?: string; projectName?: string };
}) {
  const screen = Boolean(onScreenView);
  const audio = useRef<HTMLAudioElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<LiveVoiceController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createLiveVoiceController({
      screen,
      preview,
      historyContext,
      getAudioElement: () => audio.current,
      onSend,
      sendsFreely,
      onStop,
      onApproval,
      onErrorToast: (message) => showToast(message, 'error', 10000),
    });
  }
  const controller = controllerRef.current;
  controller.setOptions({ preview, historyContext, onSend, sendsFreely, onStop, onApproval });

  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { phase, muted, pushToTalkActive, micLevel, error, errorTab, canRestartVoice, caption, watching, voiceName, pendingSend } = state;

  useEffect(() => {
    const el = captionRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [caption]);

  // Leaving the chat ends a live call (the microphone must not stay open out of
  // sight), so say so; otherwise coming back to a silent voice looks like a crash.
  useEffect(() => () => {
    if (!controller.isActive()) return;
    controller.close();
    if (preview) return;
    showToast('Live Voice ended because you left the chat. Start it again when you are back.', 'info', 5000);
  }, []);
  useEffect(() => { if (disabled) controller.close(); }, [disabled, controller]);

  // Push-to-talk: hold Spacebar (when not focused in an input) to unmute while in a live call.
  useEffect(() => {
    if (!pushToTalkActive || phase === 'idle' || phase === 'Connecting') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      controller.setTalking(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      controller.setTalking(false);
    };
    const onBlur = () => controller.setTalking(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [pushToTalkActive, phase, controller]);

  useEffect(() => {
    controller.setAgentState(agentState);
  }, [agentState, controller]);

  const active = phase !== 'idle';
  const label = active ? 'End voice' : 'Live voice';
  const micLive = phase === 'Listening' || phase === 'Speaking';
  const status = error || (active
    ? (muted && micLive ? (pushToTalkActive ? 'Hold Space to talk' : 'Mic muted') : phase)
    : '');

  useEffect(() => {
    onScreenView?.(controller.getScreenView());
  }, [onScreenView, controller, active, voiceName, status, error, errorTab, caption, watching, muted, pendingSend]);

  if (screen) return <audio ref={audio} autoPlay />;

  if (preview) return <div className="settings-live-voice-test">
    <audio ref={audio} autoPlay />
    <button type="button" className="settings-secondary" disabled={disabled && !active} onClick={controller.toggle}>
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
      title={label} aria-label={label} disabled={disabled && !active} onClick={controller.toggle}>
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
          onClick={controller.toggleMute}>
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
          <button type="button" className="settings-secondary" disabled={disabled} onClick={controller.toggle}>
            Start fresh voice session
          </button>
        )}
        {watching && <span className="terminal-chat-live-voice-watching" title={`Gemini sees “${watching}”`}>Seeing {watching}</span>}
        {caption && <div ref={captionRef} className="terminal-chat-live-voice-caption">{caption}</div>}
      </div>
    )}
    {pendingSend && createPortal(
      <ConfirmDialog
        title="Send this to the agent?"
        body={<>
          <p style={{ margin: '0 0 8px' }}>Live Voice has seen a window on your computer, so check this is what you asked for.</p>
          <p style={{ margin: 0, whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{pendingSend.text}</p>
        </>}
        confirmLabel="Send"
        cancelLabel="Don’t send"
        onConfirm={() => pendingSend.answer(true)}
        onCancel={() => pendingSend.answer(false)}
      />,
      document.body,
    )}
  </>;
}
