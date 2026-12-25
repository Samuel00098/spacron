import { contextBridge, ipcRenderer } from 'electron';

/** All the pill page can do: draw what it is sent, and report clicks and its size. */
contextBridge.exposeInMainWorld('pill', {
  onState: (cb: (state: unknown) => void) => { ipcRenderer.on('pill:state', (_e, state) => cb(state)); },
  onLevel: (cb: (level: number) => void) => { ipcRenderer.on('pill:level', (_e, level) => cb(level)); },
  send: (type: 'ready' | 'size' | 'hover' | 'blur' | 'drag' | 'action', value?: unknown) => ipcRenderer.send('spacron-pill', type, value),
});
