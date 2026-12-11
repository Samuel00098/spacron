/**
 * Push alerts for paired phones: per-device preferences, quiet hours, and the
 * Expo Push sender. Payloads are short status text only — never code, paths
 * or secrets.
 */
export type AlertKind = 'finished' | 'needs_input' | 'failed';

export interface AlertPrefs {
  finished: boolean;
  needs_input: boolean;
  failed: boolean;
  quietHours: { enabled: boolean; start: string; end: string };
}

export const DEFAULT_ALERT_PREFS: AlertPrefs = {
  finished: true,
  needs_input: true,
  failed: true,
  quietHours: { enabled: false, start: '22:00', end: '07:00' },
};

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{4,200}\]$/;
export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export const isExpoPushToken = (v: unknown): v is string => typeof v === 'string' && EXPO_TOKEN.test(v);

const hhmm = (v: unknown, fallback: string): string =>
  typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback;

/** Merge untrusted input onto known prefs; unknown keys are dropped. */
export function sanitizePrefs(input: unknown, base: AlertPrefs = DEFAULT_ALERT_PREFS): AlertPrefs {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const q = (i.quietHours && typeof i.quietHours === 'object' ? i.quietHours : {}) as Record<string, unknown>;
  return {
    finished: typeof i.finished === 'boolean' ? i.finished : base.finished,
    needs_input: typeof i.needs_input === 'boolean' ? i.needs_input : base.needs_input,
    failed: typeof i.failed === 'boolean' ? i.failed : base.failed,
    quietHours: {
      enabled: typeof q.enabled === 'boolean' ? q.enabled : base.quietHours.enabled,
      start: hhmm(q.start, base.quietHours.start),
      end: hhmm(q.end, base.quietHours.end),
    },
  };
}

const minutes = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

export function inQuietHours(q: AlertPrefs['quietHours'], now: Date): boolean {
  if (!q.enabled) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  const a = minutes(q.start);
  const b = minutes(q.end);
  if (a === b) return false;
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
}

export function shouldAlert(prefs: AlertPrefs, kind: AlertKind, now: Date): boolean {
  return prefs[kind] && !inQuietHours(prefs.quietHours, now);
}

export async function sendExpoPush(
  tokens: string[],
  title: string,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (tokens.length === 0) return false;
  try {
    const res = await fetchImpl(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(tokens.map((to) => ({ to, title: title.slice(0, 80), body: body.slice(0, 160), sound: 'default', channelId: 'agent-alerts' }))),
    });
    return res.ok;
  } catch {
    return false;
  }
}
