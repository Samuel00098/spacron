// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HolidaySnow, HolidaySnowToggle, PanelSnow, holidaySnowEnabled, isHolidaySnowSeason } from './HolidaySnow';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  holidaySnowEnabled.set(true);
});

describe('HolidaySnow', () => {
  it('paints settled snow only on the full-width canvas across the sidebars and chat', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23));
    const painted = new Set<HTMLCanvasElement>();
    const canvasPrototype: { getContext(type: '2d'): CanvasRenderingContext2D | null } = HTMLCanvasElement.prototype;
    vi.spyOn(canvasPrototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return {
        setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, fill() {},
        moveTo() {}, lineTo() {}, closePath() {},
        createLinearGradient: () => {
          painted.add(this);
          return { addColorStop() {} };
        },
      } as unknown as CanvasRenderingContext2D;
    });
    const view = render(
      <div className="rooms-content-horizontal">
        <aside><PanelSnow /></aside>
        <main><HolidaySnow /></main>
        <aside><PanelSnow /></aside>
        <HolidaySnow driftOnly />
      </div>,
    );
    vi.advanceTimersByTime(2000);
    expect([...painted]).toEqual([view.container.querySelector('.workspace-snow-drift')]);
  });

  it('activates only during the Dec 20 – Jan 2 holiday window', () => {
    expect(isHolidaySnowSeason(new Date(2026, 11, 19))).toBe(false);
    expect(isHolidaySnowSeason(new Date(2026, 11, 20))).toBe(true);
    expect(isHolidaySnowSeason(new Date(2026, 11, 25))).toBe(true);
    expect(isHolidaySnowSeason(new Date(2027, 0, 2))).toBe(true);
    expect(isHolidaySnowSeason(new Date(2027, 0, 3))).toBe(false);
    expect(isHolidaySnowSeason(new Date(2026, 6, 4))).toBe(false);
  });

  it('toggles the snow canvas on and off during the holiday season and hides outside it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0));

    const view = render(
      <>
        <HolidaySnowToggle />
        <PanelSnow />
      </>,
    );
    const toggle = screen.getByRole('button', { name: 'Hide holiday snow' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(view.container.querySelector('canvas.holiday-snow-canvas')?.closest('.panel-snow')).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Show holiday snow' }).getAttribute('aria-pressed')).toBe('false');
    expect(view.container.querySelector('canvas.holiday-snow-canvas')).toBeNull();
    view.unmount();

    vi.setSystemTime(new Date(2026, 4, 15, 10, 0, 0));
    holidaySnowEnabled.set(true);
    const offSeason = render(
      <>
        <HolidaySnowToggle />
        <HolidaySnow />
      </>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(offSeason.container.querySelector('canvas.holiday-snow-canvas')).toBeNull();
  });
});
