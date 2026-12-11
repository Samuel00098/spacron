import * as SecureStore from 'expo-secure-store';
import { parsePairing, type PairingPayload } from './pairing';

const KEY = 'spacron.pairing';

export async function loadPairing(): Promise<PairingPayload | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  return raw ? parsePairing(raw) : null;
}
export const savePairing = (p: PairingPayload) => SecureStore.setItemAsync(KEY, JSON.stringify(p));
export const clearPairing = () => SecureStore.deleteItemAsync(KEY);
