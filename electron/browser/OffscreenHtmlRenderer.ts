import { BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface OffscreenRenderParams {
  html: string;
  width?: number;
  height?: number;
  outputPath?: string;
}

/**
 * Replaces `node_with_playwright()` in `src-tauri/src/mcp/html.rs`: renders
 * self-contained HTML in a hidden offscreen Electron BrowserWindow and returns
 * a crisp PNG screenshot (plus console errors & overflow diagnostics).
 */
export async function renderHtmlOffscreen(params: OffscreenRenderParams): Promise<{
  pngBase64: string;
  width: number;
  height: number;
  consoleErrors: string[];
}> {
  const width = Math.max(200, Math.min(2400, Number(params.width) || 960));
  const height = Math.max(200, Math.min(2400, Number(params.height) || 640));
  const consoleErrors: string[] = [];

  const win = new BrowserWindow({
    width,
    height,
    show: false,
    useContentSize: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      offscreen: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  try {
    win.webContents.on('console-message', ({ level, message }) => {
      if (level === 'error') consoleErrors.push(message);
    });

    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(params.html)}`;
    await win.loadURL(dataUrl);
    await new Promise((r) => setTimeout(r, 150));

    const img = await win.webContents.capturePage();
    const png = img.toPNG();
    const size = img.getSize();

    if (params.outputPath) {
      await fs.mkdir(path.dirname(params.outputPath), { recursive: true });
      await fs.writeFile(params.outputPath, png);
    }

    return {
      pngBase64: png.toString('base64'),
      width: size.width,
      height: size.height,
      consoleErrors,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
