import { BrowserWindow, desktopCapturer, screen, type Display, type NativeImage } from 'electron';
import { cropRect, type Rect } from './areaGeometry';

export type ScreenSnapshotMode = 'area' | 'screen';

export interface ScreenSnapshot {
  pngBase64: string;
  /** False when the person clicked or pressed Enter instead of dragging a box. */
  cropped: boolean;
}

/** An overlay left open must not hold the screen for ever. */
const PICK_TIMEOUT_MS = 2 * 60 * 1000;
/** The longest side worth sending: the app shrinks pictures to this anyway. */
const MAX_SIDE = 1568;

let picking = false;

async function captureDisplay(display: Display): Promise<NativeImage> {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    },
  });
  const source = sources.find((candidate) => candidate.display_id === String(display.id))
    // Some systems leave display_id empty; only then is a lone screen a safe guess.
    ?? (sources.length === 1 ? sources[0] : undefined);
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error(process.platform === 'darwin'
      ? 'Could not see the screen. Allow Spacron under System Settings > Privacy & Security > Screen Recording.'
      : 'Could not capture this screen.');
  }
  return source.thumbnail;
}

const OVERLAY_HTML = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Select an area</title>
<style>
html,body{margin:0;height:100%;overflow:hidden;background:#000;cursor:crosshair;user-select:none}
img{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none}
#dim{position:fixed;inset:0;background:rgba(0,0,0,.4)}
#box{position:fixed;display:none;outline:2px solid #fff;box-shadow:0 0 0 100vmax rgba(0,0,0,.4)}
#tip{position:fixed;top:24px;left:50%;transform:translateX(-50%);padding:10px 16px;border-radius:10px;background:#1b1b1d;color:#fff;font:13px system-ui,sans-serif;pointer-events:none;white-space:nowrap}
</style>
<img id="shot" alt=""><div id="dim"></div><div id="box"></div>
<div id="tip">Drag to select an area. Click or press Enter for the whole screen. Esc to cancel.</div>
<script>
window.pick=(src)=>new Promise((resolve)=>{
  const dim=document.getElementById('dim'),box=document.getElementById('box'),tip=document.getElementById('tip');
  document.getElementById('shot').src=src;
  let start=null,rect=null;
  const done=(value)=>resolve(value&&{box:value.box,view:{width:innerWidth,height:innerHeight}});
  addEventListener('keydown',(e)=>{ if(e.key==='Escape')done(null); else if(e.key==='Enter')done({box:null}); });
  addEventListener('contextmenu',(e)=>{ e.preventDefault(); done(null); });
  addEventListener('pointerdown',(e)=>{ if(e.button!==0)return; start={x:e.clientX,y:e.clientY}; rect=null; tip.style.display='none'; document.body.setPointerCapture(e.pointerId); });
  addEventListener('pointermove',(e)=>{
    if(!start)return;
    rect={x:Math.min(start.x,e.clientX),y:Math.min(start.y,e.clientY),width:Math.abs(e.clientX-start.x),height:Math.abs(e.clientY-start.y)};
    dim.style.display='none';
    Object.assign(box.style,{display:'block',left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
  });
  addEventListener('pointerup',(e)=>{ if(start&&e.button===0)done({box:rect}); });
});
</script>`;

/** Show the frozen screen and let the person drag a box. Null when they cancel. */
async function pickArea(display: Display, shot: NativeImage): Promise<{ box: Rect | null; view: { width: number; height: number } } | null> {
  const win = new BrowserWindow({
    ...display.bounds,
    title: 'Select an area',
    frame: false,
    show: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    backgroundColor: '#000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const closed = new Promise<null>((resolve) => {
      win.once('closed', () => resolve(null));
      win.webContents.once('render-process-gone', () => resolve(null));
      timer = setTimeout(() => resolve(null), PICK_TIMEOUT_MS);
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`);
    // JPEG only for showing: a full-size PNG of a big screen is slow to build.
    const src = `data:image/jpeg;base64,${shot.toJPEG(90).toString('base64')}`;
    const picked = win.webContents.executeJavaScript(`window.pick(${JSON.stringify(src)})`);
    // Again after creation: Windows can size a new window for the wrong display's scale.
    win.setBounds(display.bounds);
    win.show();
    win.focus();
    return await Promise.race([picked, closed]);
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}

/**
 * Capture the display under the cursor, or a box the person drags on it, for
 * their own SnapShots shortcut. Only the app window can ask for this; agents
 * have no path to it. Null when they cancel.
 */
export async function captureScreenSnapshot(mode: ScreenSnapshotMode): Promise<ScreenSnapshot | null> {
  if (picking) return null;
  picking = true;
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    let shot = await captureDisplay(display);
    let cropped = false;
    if (mode === 'area') {
      const picked = await pickArea(display, shot);
      if (!picked) return null;
      const rect = cropRect(picked.box, picked.view, shot.getSize());
      if (rect) {
        shot = shot.crop(rect);
        cropped = true;
      }
    }
    const { width, height } = shot.getSize();
    if (Math.max(width, height) > MAX_SIDE) {
      shot = shot.resize({ ...(width >= height ? { width: MAX_SIDE } : { height: MAX_SIDE }), quality: 'best' });
    }
    return { pngBase64: shot.toPNG().toString('base64'), cropped };
  } finally {
    picking = false;
  }
}
