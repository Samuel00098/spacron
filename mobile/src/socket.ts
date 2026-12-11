import { PinnedWebSocket, pinnedSocketAvailable } from '../modules/pinned-socket';
import type { PairingPayload } from './pairing';
import type { SocketFactory } from './client';

/** Real pairing needs the pinned native socket (dev-client build). Expo Go falls back to a plain socket,
 *  which only works against a certificate the phone already trusts. */
export function socketFactoryFor(pairing: PairingPayload): SocketFactory {
  const plain: SocketFactory = (u, p) => new WebSocket(u, p);
  if (!pinnedSocketAvailable()) return plain;
  const serverUrl = pairing.server?.url;
  // The remote server presents a normal trusted certificate; only the laptop's self-signed one is pinned.
  return (u, p) => (serverUrl && u === serverUrl ? plain(u, p) : new PinnedWebSocket(u, p, pairing.fingerprint) as unknown as WebSocket);
}
