# Record Bug / local replay

- **Shared types/constants** live in `src/lib/services/bugRecorderTypes.ts` and are imported by both Electron main (`electron/browser/BugRecorder.ts`, `BrowserManager.ts`) and the renderer. Keep it dependency-free; Electron bundles it with esbuild.
- **Page scripts** (`electron/browser/bugRecorderScript.ts`) run in isolated world `BUG_RECORDER_WORLD_ID` (779) and talk back only via `console.info` with `BUG_RECORDER_STEP_PREFIX` / `BUG_RECORDER_STOP_PREFIX`. `BrowserManager`'s console-message handler must filter both prefixes out of `browser:console` or recorder traffic appears in the user console.
- **Memory only:** recordings/screenshots are never persisted; one session at a time, 40-step cap. No model calls or prompt changes may be added here without revisiting `docs/spacron-verification-plan.md`.
- **Preload seam:** `bridge.browser.bugRecorder.{start,stop,discard,get,replay}`; live snapshots arrive on `browser:bug-recording`. Replay sends real `sendInputEvent` mouse clicks (coordinates × zoom factor) after resolving a unique locator, and refuses to act on ambiguous/covered targets.
- **IPC/type pattern:** every new method needs edits in `electron/main.ts`, `electron/preload.ts`, `src/lib/platform/bridge.ts`.
