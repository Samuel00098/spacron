import * as SecureStore from 'expo-secure-store';
import { parsePairing, type PairingPayload } from './pairing';
import type { ThemePreference } from './theme';

const KEY = 'spacron.pairing';

export async function loadPairing(): Promise<PairingPayload | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  return raw ? parsePairing(raw) : null;
}
export const savePairing = (p: PairingPayload) => SecureStore.setItemAsync(KEY, JSON.stringify(p));
export const clearPairing = () => SecureStore.deleteItemAsync(KEY);

const THEME_KEY = 'spacron.theme';
const NOTIFICATIONS_KEY = 'spacron.notifications';

export async function loadTheme(): Promise<ThemePreference> {
  const value = await SecureStore.getItemAsync(THEME_KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

export const saveTheme = (value: ThemePreference) => SecureStore.setItemAsync(THEME_KEY, value);

export async function loadNotificationsEnabled(): Promise<boolean> {
  return (await SecureStore.getItemAsync(NOTIFICATIONS_KEY)) !== 'off';
}

export const saveNotificationsEnabled = (enabled: boolean) =>
  SecureStore.setItemAsync(NOTIFICATIONS_KEY, enabled ? 'on' : 'off');

const SNOW_KEY = 'spacron.snow';

export async function loadSnowEnabled(): Promise<boolean> {
  return (await SecureStore.getItemAsync(SNOW_KEY)) !== 'off';
}

export const saveSnowEnabled = (enabled: boolean) => SecureStore.setItemAsync(SNOW_KEY, enabled ? 'on' : 'off');

const LAST_ACTIVE_KEY = 'spacron.lastActive';

/** When the app was last on screen, or null before it was ever recorded. */
export async function loadLastActive(): Promise<number | null> {
  return Number(await SecureStore.getItemAsync(LAST_ACTIVE_KEY)) || null;
}

export const saveLastActive = (at: number) => SecureStore.setItemAsync(LAST_ACTIVE_KEY, String(at));

const CONSENT_KEY = 'spacron.consent';

export async function loadConsent(): Promise<boolean> {
  return (await SecureStore.getItemAsync(CONSENT_KEY)) === 'agreed';
}

export async function saveConsent(): Promise<void> {
  await SecureStore.setItemAsync(CONSENT_KEY, 'agreed');
}
