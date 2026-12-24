/**
 * One look for every mic. There is a single, app-wide dictation: a chat's
 * composer shows it when the words are headed for that box, and the title bar's
 * mic shows it otherwise (terminals above all).
 */
import { useEffect, useRef, type RefObject } from 'react';
import { useStore } from '$lib/react/useStore';
import {
  abortTranscription,
  dictationComposer,
  sendTranscriptionNow,
  transcriptionActive,
  transcriptionLevel,
  transcriptionRefining,
  transcriptionState,
  transcriptionWordCount,
} from '$lib/services/transcription-hotkey';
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

/** The in-the-box form of the "Listening" pill (used by the title bar). */
export function DictationNote({ phase }: { phase: DictationPhase }) {
  if (phase === 'idle') return null;
  return (
    <div className="dictation-note" role="status">
      <span className="dictation-note-dot" aria-hidden="true" />
      {phase === 'listening' ? 'Listening… Esc to finish' : 'Transcribing…'}
    </div>
  );
}

const WAVE_PITCH_PX = 4.5;
const WAVE_BAR_WIDTH_PX = 1.8;
const WAVE_SAMPLE_INTERVAL_MS = 55;
const WAVE_MIN_BAR_PX = 2;
const WAVE_MAX_HEIGHT_RATIO = 0.84;
const WAVE_SILENCE_FLOOR = 0.004;
const WAVE_FULL_SCALE_RMS = 0.12;
const WAVE_GAMMA = 0.72;

function normalizeRms(rms: number): number {
  if (!(rms > WAVE_SILENCE_FLOOR)) return 0;
  return Math.min(1, Math.pow((rms - WAVE_SILENCE_FLOOR) / WAVE_FULL_SCALE_RMS, WAVE_GAMMA));
}

/**
 * Compact horizontal scrolling waveform strip shown inside composers directly
 * above the model-picker footer bar. Live transcribed words stay visible in the
 * textarea above it, and the footer toolbar stays untouched below it.
 */
export function DictationWaveformBar({ phase }: { phase: DictationPhase }) {
  const engineState = useStore(transcriptionState);
  const wordCount = useStore(transcriptionWordCount);
  const refining = useStore(transcriptionRefining);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    if (phase === 'idle') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 160;
    let height = 22;
    let dpr = 1;
    let samples: number[] = [];
    let peakRms = 0;
    let lastSampleAt = 0;
    let rafId = 0;

    const ensureCapacity = () => {
      const targetCount = Math.max(12, Math.floor(width / WAVE_PITCH_PX));
      if (samples.length < targetCount) {
        samples = [...new Array<number>(targetCount - samples.length).fill(0), ...samples];
      } else if (samples.length > targetCount) {
        samples = samples.slice(samples.length - targetCount);
      }
      return targetCount;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      width = Math.max(60, Math.floor(rect.width));
      height = Math.max(18, Math.floor(rect.height || 22));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ensureCapacity();
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const count = ensureCapacity();
      const totalWidth = (count - 1) * WAVE_PITCH_PX + WAVE_BAR_WIDTH_PX;
      const startX = Math.max(0, (width - totalWidth) / 2);
      const midY = height / 2;
      const maxBarH = Math.max(WAVE_MIN_BAR_PX, height * WAVE_MAX_HEIGHT_RATIO);
      const ink = getComputedStyle(canvas).color || 'rgba(244, 244, 245, 0.72)';
      const isProcessing = phaseRef.current === 'processing';

      for (let i = 0; i < count; i += 1) {
        const level = reducedMotion ? 0 : samples[i] ?? 0;
        const barH = Math.max(WAVE_MIN_BAR_PX, level * maxBarH);
        const x = startX + i * WAVE_PITCH_PX;
        const y = midY - barH / 2;

        // Quiet bars sit as soft dots; voiced bars brighten crisply.
        const baseAlpha = level > 0.04 ? 0.55 + level * 0.45 : 0.32;
        ctx.globalAlpha = isProcessing ? baseAlpha * 0.55 : baseAlpha;
        ctx.fillStyle = ink;
        ctx.beginPath();
        const radius = WAVE_BAR_WIDTH_PX / 2;
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, WAVE_BAR_WIDTH_PX, barH, radius);
        } else {
          ctx.rect(x, y, WAVE_BAR_WIDTH_PX, barH);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    resize();
    draw();

    const unsubscribe = transcriptionLevel.subscribe((rms) => {
      if (rms > peakRms) peakRms = rms;
    });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        resize();
        draw();
      });
      resizeObserver.observe(canvas);
    }

    if (!reducedMotion) {
      const tick = (now: number) => {
        if (!lastSampleAt) lastSampleAt = now;
        if (now - lastSampleAt >= WAVE_SAMPLE_INTERVAL_MS) {
          if (phaseRef.current === 'listening') {
            samples.push(normalizeRms(peakRms));
            if (samples.length > Math.max(12, Math.floor(width / WAVE_PITCH_PX))) {
              samples.shift();
            }
          }
          peakRms = 0;
          lastSampleAt = now;
          draw();
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      unsubscribe();
      resizeObserver?.disconnect();
    };
  }, [phase]);

  if (phase === 'idle') return null;

  const isProcessing = phase === 'processing';
  const statusLabel = isProcessing
    ? (refining ? 'Polishing…' : 'Transcribing…')
    : engineState === 'idle'
      ? 'Starting mic…'
      : wordCount > 0
        ? `Listening · ${wordCount}w`
        : 'Listening…';

  return (
    <div className={`dictation-waveform-bar${isProcessing ? ' is-processing' : ''}`} role="status" aria-live="polite">
      <div className="dictation-waveform-status">
        <span className="dictation-note-dot" aria-hidden="true" />
        <span className="dictation-waveform-label">{statusLabel}</span>
      </div>
      <canvas ref={canvasRef} className="dictation-waveform-canvas" aria-hidden="true" />
      <div className="dictation-waveform-actions">
        <button
          type="button"
          className="dictation-waveform-btn is-cancel"
          disabled={isProcessing}
          title="Cancel dictation (Ctrl+Esc)"
          aria-label="Cancel dictation"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => abortTranscription()}
        >
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M2.5 2.5 9.5 9.5M9.5 2.5 2.5 9.5" />
          </svg>
        </button>
        <button
          type="button"
          className="dictation-waveform-btn is-stop"
          disabled={isProcessing}
          title="Finish dictation (Esc)"
          aria-label="Finish dictation"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => sendTranscriptionNow()}
        >
          {isProcessing ? (
            <svg className="dictation-spin" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.2-8.56" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" rx="1.6" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
