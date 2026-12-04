import { getElectronBridge } from '../bridge';
import { errorText, INTERNET_ISSUE_MESSAGE, isRequestConnectionError } from '../../utils/explainError';

let fallbackChannelId = 1;

export class Channel<T = unknown> {
  public id: string | number = '';
  private _onmessage: (response: T) => void = () => {};
  private _dispose: (() => void) | null = null;

  constructor(onmessage?: (response: T) => void) {
    if (onmessage) this._onmessage = onmessage;
    const bridge = getElectronBridge();
    if (bridge) {
      const reg = bridge.registerChannel((payload) => {
        this._onmessage(payload as T);
      });
      this.id = reg.id;
      this._dispose = reg.dispose;
    } else {
      this.id = `local-${fallbackChannelId++}`;
    }
  }

  set onmessage(handler: (response: T) => void) {
    this._onmessage = handler;
  }

  get onmessage(): (response: T) => void {
    return this._onmessage;
  }

  toJSON(): string {
    return `__CHANNEL__:${this.id}`;
  }

  dispose(): void {
    this._dispose?.();
    this._dispose = null;
  }
}

function serializeArgs(args?: Record<string, unknown>): Record<string, unknown> {
  if (!args) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v instanceof Channel) {
      out[k] = v.toJSON();
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function invoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
  _options?: unknown,
): Promise<T> {
  const bridge = getElectronBridge();
  if (!bridge) {
    throw new Error(`Desktop bridge unavailable for command '${cmd}'`);
  }
  try {
    return await bridge.invoke<T>(cmd, serializeArgs(args));
  } catch (error) {
    if (isRequestConnectionError(errorText(error))) {
      throw Object.assign(new Error(INTERNET_ISSUE_MESSAGE), { cause: error });
    }
    throw error;
  }
}

export function convertFileSrc(filePath: string, _protocol = 'asset'): string {
  const bridge = getElectronBridge();
  if (bridge) {
    return bridge.convertFileSrc(filePath);
  }
  return filePath;
}

export function isTauri(): boolean {
  return getElectronBridge() !== null;
}
