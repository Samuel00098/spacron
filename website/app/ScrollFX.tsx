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

    // Subtle 3D lean on the hero workspace window.
    const terminal = document.querySelector<HTMLElement>('.terminal');
    let raf = 0;
    const onTilt = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!terminal) return;
        const rect = terminal.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        const dist = Math.hypot(x, y);
        const strength = Math.max(0, 1 - dist * 1.35);
        terminal.style.setProperty('--tx', `${(-y * 3.5 * strength).toFixed(2)}deg`);
        terminal.style.setProperty('--ty', `${(x * 3.5 * strength).toFixed(2)}deg`);
      });
    };
    window.addEventListener('pointermove', onTilt, { passive: true });

    return () => {
      io.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointermove', onTilt);
      cancelAnimationFrame(raf);
    };
  }, [pathname]);

  return null;
}
