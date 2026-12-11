import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ALERT_PREFS, inQuietHours, sanitizePrefs, sendExpoPush, shouldAlert } from './pushAlerts';

const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m);

describe('pushAlerts', () => {
  it('handles quiet hours that wrap midnight', () => {
    const q = { enabled: true, start: '22:00', end: '07:00' };
    expect(inQuietHours(q, at(23))).toBe(true);
    expect(inQuietHours(q, at(6, 59))).toBe(true);
    expect(inQuietHours(q, at(7))).toBe(false);
    expect(inQuietHours(q, at(12))).toBe(false);
    expect(inQuietHours({ ...q, enabled: false }, at(23))).toBe(false);
  });

  it('suppresses by kind and quiet hours, and sanitizes input', () => {
    const p = sanitizePrefs({ failed: false, quietHours: { enabled: true, start: 'bad', end: '08:30' }, x: 1 });
    expect(p.quietHours.start).toBe('22:00');
    expect(p.quietHours.end).toBe('08:30');
    expect(shouldAlert(p, 'failed', at(12))).toBe(false);
    expect(shouldAlert(p, 'finished', at(23))).toBe(false);
    expect(shouldAlert(DEFAULT_ALERT_PREFS, 'finished', at(23))).toBe(true);
  });

  it('posts a short payload to Expo and survives network errors', async () => {
    const f = vi.fn(async () => ({ ok: true }) as Response);
    expect(await sendExpoPush(['ExponentPushToken[abcd1234]'], 'T'.repeat(200), 'b', f as unknown as typeof fetch)).toBe(true);
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body[0].title.length).toBe(80);
    const bad = vi.fn(async () => { throw new Error('offline'); });
    expect(await sendExpoPush(['ExponentPushToken[abcd1234]'], 't', 'b', bad as unknown as typeof fetch)).toBe(false);
  });
});
