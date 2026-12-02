import { getElectronBridge } from '../bridge';

export async function readText(): Promise<string> {
  const bridge = getElectronBridge();
  if (bridge) return bridge.clipboard.readText();
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    return navigator.clipboard.readText();
  }
  return '';
}

export async function writeText(text: string): Promise<void> {
  const bridge = getElectronBridge();
  if (bridge) return bridge.clipboard.writeText(text);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
}

export async function readImage() {
  const bridge = getElectronBridge();
  if (!bridge) throw new Error('Clipboard image bridge unavailable');
  const img = await bridge.clipboard.readImage();
  if (!img) throw new Error('Clipboard has no image');
  return {
    rgba: async () => img.rgba,
    size: async () => ({ width: img.width, height: img.height }),
  };
}

export async function writeImage(image: number[] | Uint8Array | ArrayBuffer): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge) return;
  const bytes =
    image instanceof Uint8Array
      ? image
      : image instanceof ArrayBuffer
        ? new Uint8Array(image)
        : new Uint8Array(image);
  return bridge.clipboard.writeImage(bytes);
}
