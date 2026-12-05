/**
 * One look for every mic. There is a single, app-wide dictation: a chat's
 * composer shows it when the words are headed for that box, and the title bar's
 * mic shows it otherwise (terminals above all).
 */
import type { RefObject } from 'react';
import { useStore } from '$lib/react/useStore';
import { dictationComposer, transcriptionActive, transcriptionState } from '$lib/services/transcription-hotkey';
import VoiceInputIcon from './VoiceInputIcon';
import './DictationControls.css';

export type DictationPhase = 'idle' | 'listening' | 'processing';

/**
 * Live dictation now streams directly inside the target composer textarea
 * (`transcription-hotkey.ts` live span), so no separate preview box is shown
 * above or below the composer.
 */
export function DictationPreview(_props: { textarea: RefObject<HTMLTextAreaElement | null> }) {
  return null;
}

function useAppDictation(): DictationPhase {
  const active = useStore(transcriptionActive);
  const phase = useStore(transcriptionState);
  if (phase === 'processing') return 'processing';
  // `active` goes up before the mic opens, so the button answers the click at once.
  return active || phase !== 'idle' ? 'listening' : 'idle';
}

/** The dictation as seen by the composer holding `textarea`. */
export function useComposerDictation(textarea: RefObject<HTMLTextAreaElement | null>): DictationPhase {
  const owner = useStore(dictationComposer);
  const phase = useAppDictation();
  return owner && owner === textarea.current ? phase : 'idle';
}

/** The dictation as seen by the title bar: anything no composer is showing. */
export function useTitleBarDictation(): DictationPhase {
  const owner = useStore(dictationComposer);
  const phase = useAppDictation();
  return owner ? 'idle' : phase;
}

/** Mic, then a stop square while listening, then a spinner while transcribing. */
export function DictationIcon({ phase, className }: { phase: DictationPhase; className?: string }) {
  if (phase === 'listening') {
    return (
      <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="5.5" y="5.5" width="13" height="13" rx="1.6" />
      </svg>
    );
  }
  if (phase === 'processing') {
    return (
      <svg className={`dictation-spin${className ? ` ${className}` : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-6.2-8.56" />
      </svg>
    );
  }
  return <VoiceInputIcon className={className} />;
}

/** The in-the-box form of the "Listening" pill. */
export function DictationNote({ phase }: { phase: DictationPhase }) {
  if (phase === 'idle') return null;
  return (
    <div className="dictation-note" role="status">
      <span className="dictation-note-dot" aria-hidden="true" />
      {phase === 'listening' ? 'Listening… Esc to finish' : 'Transcribing…'}
    </div>
  );
}
