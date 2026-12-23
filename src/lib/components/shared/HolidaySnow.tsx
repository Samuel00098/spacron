import { useEffect, useRef } from 'react';
import { persisted, bool } from '$lib/stores/chatViewSettings';
import { useStore } from '$lib/react/useStore';
import { SnowPile } from './snowPile';
import './HolidaySnow.css';

/**
 * Seasonal falling-dot snow shown behind chat views during the holidays
 * (Dec 20 – Jan 2), piling up at the bottom until it melts and starts over. Opt-out via the titlebar snowflake toggle, paused when
 * the window is hidden, and respectful of `prefers-reduced-motion`.
 */
export function isHolidaySnowSeason(date: Date = new Date()): boolean {
  const month = date.getMonth(); // 0 = Jan, 11 = Dec
  const day = date.getDate();
  return (month === 11 && day >= 20) || (month === 0 && day <= 2);
}

export const holidaySnowEnabled = persisted('spacron_holiday_snow', true, bool(true));

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  sway: number;
  alpha: number;
}

function seedFlakes(width: number, height: number): Flake[] {
  const area = Math.max(1, width * height);
  const count = Math.min(72, Math.max(24, Math.round(area / 18_000)));
  const flakes: Flake[] = [];
  for (let i = 0; i < count; i += 1) {
    flakes.push({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 0.75 + Math.random() * 1.25,
      vy: 8 + Math.random() * 16,
      vx: (Math.random() - 0.5) * 4,
      phase: Math.random() * Math.PI * 2,
      sway: 6 + Math.random() * 10,
      alpha: 0.14 + Math.random() * 0.26,
    });
  }
  return flakes;
}

function dotRgb(): string {
  if (typeof document === 'undefined') return '255, 255, 255';
  const light = document.documentElement.classList.contains('light-theme');
  return light ? '95, 112, 138' : '255, 255, 255';
}

export function HolidaySnow() {
  const enabled = useStore(holidaySnowEnabled);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const active = isHolidaySnowSeason() && enabled;

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    const motionQuery = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    let reducedMotion = Boolean(motionQuery?.matches);

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    const pile = new SnowPile();
    // Snow lies over a panel's own controls and over terminal text, so it stays lower there.
    const [depth, alpha] = canvas.closest('.pane-snow') ? [12, 0.2] : canvas.closest('.panel-snow') ? [22, 0.32] : [36, 0.34];
    let rafId: number | null = null;
    let lastTime = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(1, Math.floor(rect.width));
      const nextH = Math.max(1, Math.floor(rect.height));
      if (nextW === width && nextH === height) return;
      width = nextW;
      height = nextH;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      flakes = seedFlakes(width, height);
      const fallSpeed = flakes.reduce((sum, f) => sum + f.vy, 0);
      pile.resize(width, Math.min(depth, height * 0.06), fallSpeed / height);
    };

    const draw = (dt: number, nowSec: number) => {
      if (!width || !height) return;
      ctx!.clearRect(0, 0, width, height);
      const rgb = dotRgb();
      if (dt > 0) pile.step(dt);
      pile.draw(ctx!, height, rgb, alpha);
      for (const f of flakes) {
        if (dt > 0) {
          f.y += f.vy * dt;
          f.x += (f.vx + Math.sin(nowSec * 0.65 + f.phase) * f.sway * 0.25) * dt;
          if (f.y + f.r > height - pile.heightAt(f.x)) {
            pile.land(f.x);
            f.y = -f.r;
            f.x = Math.random() * width;
          }
          if (f.x < -f.r) f.x = width + f.r;
          else if (f.x > width + f.r) f.x = -f.r;
        }
        ctx!.fillStyle = `rgba(${rgb}, ${f.alpha.toFixed(3)})`;
        ctx!.beginPath();
        ctx!.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx!.fill();
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      if (document.hidden || reducedMotion) {
        rafId = null;
        return;
      }
      const dt = lastTime ? Math.min(0.08, (now - lastTime) / 1000) : 0;
      lastTime = now;
      draw(dt, now / 1000);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      stopLoop();
      if (document.hidden) return;
      if (reducedMotion) {
        draw(0, 0);
        return;
      }
      lastTime = 0;
      rafId = requestAnimationFrame(tick);
    };

    resize();
    startLoop();

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          resize();
          if (reducedMotion) draw(0, 0);
        })
      : null;
    ro?.observe(canvas);

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      startLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);
    motionQuery?.addEventListener?.('change', onMotionChange);

    return () => {
      stopLoop();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery?.removeEventListener?.('change', onMotionChange);
    };
  }, [active]);

  if (!active) return null;
  return <canvas ref={canvasRef} className="holiday-snow-canvas" aria-hidden="true" />;
}

/** Snow drifting over a whole panel; it never takes clicks. The panel must be
 *  positioned. Leave it off panels holding a chat or terminal: those have their own. */
export function PanelSnow() {
  return <div className="panel-snow" aria-hidden="true"><HolidaySnow /></div>;
}

export function HolidaySnowToggle() {
  const enabled = useStore(holidaySnowEnabled);
  if (!isHolidaySnowSeason()) return null;
  const label = enabled ? 'Hide holiday snow' : 'Show holiday snow';
  return (
    <button
      type="button"
      className={`icon-btn holiday-snow-toggle${enabled ? ' active' : ''}`}
      onClick={() => holidaySnowEnabled.set(!enabled)}
      aria-label={label}
      aria-pressed={enabled}
      title={label}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2v20M4.93 7l14.14 10M19.07 7 4.93 17" />
        <path d="m9.5 4.5 2.5 2.5 2.5-2.5M9.5 19.5 12 17l2.5 2.5M4.5 10.5 7 9.5 6.5 7M19.5 13.5 17 14.5l.5 2.5M6.5 17 7 14.5l-2.5-1M17.5 7 17 9.5l2.5 1" />
      </svg>
    </button>
  );
}
