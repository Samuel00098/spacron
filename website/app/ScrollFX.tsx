'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Scroll-triggered reveal engine for the marketing site.
 *
 * Any element carrying `data-reveal` starts hidden (CSS) and animates in when
 * it enters the viewport. `data-reveal="left" | "right" | "up" | "scale"` picks
 * the direction; `--reveal-delay` staggers it. Re-binds on route changes so
 * client-side Next.js navigations always reveal cleanly.
 */
export default function ScrollFX() {
  const pathname = usePathname();

  useEffect(() => {
    const revealed = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          revealed.add(el);
          el.classList.add('is-in');
          const parent = el.parentElement;
          if (parent && !parent.dataset.staggered) {
            parent.dataset.staggered = '1';
            Array.from(parent.children).forEach((child, i) => {
              if (
                child instanceof HTMLElement &&
                child.hasAttribute('data-reveal') &&
                !child.style.getPropertyValue('--reveal-delay')
              ) {
                child.style.setProperty('--reveal-delay', `${Math.min(i * 65, 460)}ms`);
              }
            });
          }
          io.unobserve(el);
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
    );

    const observeAll = () => {
      document.querySelectorAll('[data-reveal]').forEach((el) => {
        if (!revealed.has(el)) io.observe(el);
      });
    };
    observeAll();

    // Pointer spotlight on buttons, agent cards, and deck cards.
    const onMove = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('.btn, .agents-card, .showcase-tab');
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      target.style.setProperty('--my', `${e.clientY - rect.top}px`);
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    // 3D depth: window lean and rise, card tilt, hero logo parallax.
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const terminal = document.querySelector<HTMLElement>('.showcase-window');
    const hero = document.querySelector<HTMLElement>('.hero');
    let card: HTMLElement | null = null;
    let raf = 0;
    let scrollRaf = 0;

    const releaseCard = () => {
      card?.classList.remove('is-tilting');
      card = null;
    };

    const onTilt = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (terminal) {
          const rect = terminal.getBoundingClientRect();
          const x = (e.clientX - rect.left) / rect.width - 0.5;
          const y = (e.clientY - rect.top) / rect.height - 0.5;
          const strength = Math.max(0, 1 - Math.hypot(x, y) * 1.35);
          terminal.style.setProperty('--tx', `${(-y * 3.5 * strength).toFixed(2)}deg`);
          terminal.style.setProperty('--ty', `${(x * 3.5 * strength).toFixed(2)}deg`);
        }

        hero?.style.setProperty('--px', (e.clientX / window.innerWidth - 0.5).toFixed(3));
        hero?.style.setProperty('--py', (e.clientY / window.innerHeight - 0.5).toFixed(3));

        const next =
          (e.target as Element | null)?.closest<HTMLElement>(
            '.feature-card, .pillar-card, .insight-card, .dark-panel, .download-card',
          ) ?? null;
        if (next !== card) releaseCard();
        if (!next) return;
        card = next;
        const rect = next.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        // Large panels lean less than small cards.
        const max = rect.width > 400 ? 3.5 : 7;
        next.style.setProperty('--reveal-delay', '0ms');
        next.style.setProperty('--mx', `${px}px`);
        next.style.setProperty('--my', `${py}px`);
        next.style.setProperty('--rx', `${((0.5 - py / rect.height) * max).toFixed(2)}deg`);
        next.style.setProperty('--ry', `${((px / rect.width - 0.5) * max).toFixed(2)}deg`);
        next.classList.add('is-tilting');
      });
    };

    // The window starts leaned back and stands upright as it scrolls into view.
    // Measured on the wrapper, which the tilt itself does not move.
    const onScroll = () => {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(() => {
        const wrap = terminal?.parentElement;
        if (!terminal || !wrap) return;
        const vh = window.innerHeight;
        const lean = Math.min(1, Math.max(0, (wrap.getBoundingClientRect().top - vh * 0.12) / (vh * 0.6)));
        terminal.style.setProperty('--st', `${(lean * 14).toFixed(2)}deg`);
      });
    };

    if (!calm) {
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll);
      if (finePointer) {
        window.addEventListener('pointermove', onTilt, { passive: true });
        document.documentElement.addEventListener('pointerleave', releaseCard);
      }
    }

    return () => {
      io.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointermove', onTilt);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      document.documentElement.removeEventListener('pointerleave', releaseCard);
      releaseCard();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(scrollRaf);
    };
  }, [pathname]);

  return null;
}
