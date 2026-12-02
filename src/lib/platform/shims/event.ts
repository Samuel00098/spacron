import { getElectronBridge } from '../bridge';

export type UnlistenFn = () => void;

export interface Event<T> {
  event: string;
  id: number;
  payload: T;
}

export type EventCallback<T> = (event: Event<T>) => void;

let nextEventId = 1;

export async function listen<T = unknown>(
  event: string,
  handler: EventCallback<T>,
  _options?: unknown,
): Promise<UnlistenFn> {
  const bridge = getElectronBridge();
  if (!bridge) return () => {};
  return bridge.listen(event, (payload) => {
    handler({
      event,
      id: nextEventId++,
      payload: payload as T,
    });
  });
}

export async function once<T = unknown>(
  event: string,
  handler: EventCallback<T>,
  _options?: unknown,
): Promise<UnlistenFn> {
  const bridge = getElectronBridge();
  if (!bridge) return () => {};
  let unlisten: UnlistenFn = () => {};
  unlisten = bridge.listen(event, (payload) => {
    unlisten();
    handler({
      event,
      id: nextEventId++,
      payload: payload as T,
    });
  });
  return unlisten;
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  const bridge = getElectronBridge();
  if (bridge) {
    bridge.emitLocal(event, payload);
  }
}
