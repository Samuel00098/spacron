# Dash in its own process: plan

Status: steps 1 to 7 are built (25 December 2026). Dash runs by default in its
own hidden window (`dash.html`) created by `electron/main.ts` (`SPACRON_DASH_IN_MAIN=1`
switches back to the main window if needed).

- Step 1: `services/dash-host.ts`, filled in by `services/dash-host-main.ts` and `services/dash-host-engine.ts`.
- Step 2: `electron/native/appPages.ts`; `preload.ts` puts the page's name in its channel ids.
- Step 3: `platform/page.ts`; `session-store.ts` names its storage and virtual pane id range by page;
  `platform/dash-storage-guard.ts` and `services/idb-kv.ts` prevent Dash from overwriting main-window storage.
- Step 4: `electron/native/dashEngine.ts`, `dash.html`, `src/dash.ts`, `src/dash-boot.ts`, `services/dash-client.ts`;
  settings/theme/account sync (including immediate mid-task Full-access revocation); per-owner desktop grant routing with
  immediate refusal when the owner is gone; direct daemon stop + ACP cleanup from `main.ts` when the engine is down.
- Step 5: `services/live-voice-session.ts` extracted from `LiveAgentVoice.tsx`; dictation and Live Voice screen calls
  run in the hidden Dash engine (`voice:dash:` prefix) and forward voice history to the single writer in main.
- Step 6: `exportStructuredRecordForHandover` / `importHandedOverStructuredRecord` in `session-store.ts` for atomic
  "Open chat" handover (idle and mid-reply); single auto-restart on crash with a "Continue" prompt that never repeats
  clicks on its own, plus crash-loop pause with manual "Restart".
- Step 7: Enabled by default in Electron; `mainWindow` reload/crash no longer tears down the pill, indicator, or Dash
  engine, while Quit / Update / Factory reset dispose of everything cleanly.

## Goal

Dash (the computer agent) keeps working when Spacron's main window is closed,
reloaded or crashed, because its logic no longer lives in that window.

Not goals: making Dash faster, running it while the computer sleeps, or keeping
it alive after Quit Spacron. It stays part of Spacron, not a second app.

## Today

| Part | Where it runs | Survives a main window crash? |
|---|---|---|
| Pill drawing (`electron/native/agentPill.ts`) | its own window | the window does, but nothing drives it |
| Dash's logic (`services/agent-pill.ts`, `computer-agent*.ts`) | main window | no |
| Chat sessions Dash uses (`structured-chat/*`) | main window | no |
| Microphone, live call (`LiveAgentVoice.tsx`) | main window | no |
| Permission answers (`computerUse.ts`, `computer-use-access.ts`) | main window | no |
| Agent CLI, mouse and keyboard, payment and password checks | daemon | the process does, but nothing listens to it |

## Design

One hidden window, the **Dash engine**: a second page of the same app
(`dash.html`) with no React shell, created by `electron/main.ts`.

- A hidden window, not a Node process or Rust: the existing code needs the
  microphone, sound, IndexedDB and the page's stores, so it moves almost as is.
- It starts when the pill is shown and closes when the pill is hidden and idle.
- Both pages use the one daemon through `main.ts`. The daemon does not change.
- Each piece of state has **one owner**. The engine owns Dash's chats, calls and
  permission answers; the main window owns everything else.

## What stands in the way

1. **Chat storage has one writer.** `session-store.ts` loads every record from one
   `localStorage` key and writes the whole set back. Two pages doing that would
   erase each other's chats. This is the largest risk: it can lose user data.
2. **Events only reach the main window.** `emitToRenderer` and both channel
   senders in `main.ts` send to `mainWindow`. Channel ids (`ch_<time>_<n>`, made in
   `preload.ts`) could also be the same in two pages.
3. **Permission requests would arrive twice.** `mcp:desktop-grant-request` is a
   broadcast, so both pages would see it, and both could answer.
4. **IPC trusts only the main window.** The `spacron:pill:*` handlers check that
   the sender is `mainWindow`.
5. **Settings are per page in memory.** A model, voice or full-access change must
   reach the engine at once. Full access matters most: turning it off must apply
   immediately.
6. **"Open chat" crosses the line.** It turns Dash's chat into a normal one, so
   ownership must be handed over, sometimes in the middle of a reply.
7. **Dash's code imports main-window stores** (layout, chat navigation, toasts).

## Steps

Each step ships alone and leaves Dash working. The engine stays behind an
off-by-default setting until step 6.

1. **Separate Dash from the main window's interface.** Replace the layout,
   navigation and toast imports in `agent-pill.ts` with a small list of requests
   ("open this chat", "open settings"). Still one window, no visible change.
2. **Route messages by window.** Events and channels go to the window that asked;
   channel ids get a per-window prefix; the pill handlers accept the engine.
3. **Give Dash its own chat storage.** The session store takes a storage name, so
   the engine reads and writes only Dash's records. Test that neither page can
   change the other's.
4. **Run typed tasks in the engine.** Settings changes are forwarded. A permission
   request goes only to the owner of its chat; with no owner it is refused.
5. **Move voice and calls.** Dictation, then `LiveAgentVoice` split into its logic
   (engine) and its screen parts.
6. **Hand over and recover.** "Open chat" moves the record: the engine finishes
   writing, lets go, then the main window takes it. If the engine crashes, it
   restarts once and the pill offers to continue. It never repeats a click on its
   own, because the last action may already have happened.
7. **Switch it on by default,** then remove the old path after a release.

## Must not change

- Payment and password limits. They are enforced in the daemon and stay there.
- Ctrl+Alt+Esc and the double Escape. They do not go through either page.
- The pill's stop button. Today it goes through the page that runs Dash, so step 4
  must also let `main.ts` stop the daemon directly if the engine has crashed.
- How quickly Dash starts. Measure before step 1 and after steps 4 and 5.

## Checks before switching on

- During a real task: close, reload and force-crash the main window. Dash carries on.
- Force-crash the engine. The main window's chats are untouched and Dash offers to continue.
- Switch model, voice and full access during a task.
- "Open chat" while idle and in the middle of a reply; no message lost or doubled.
- One permission request gives one question.
- Quit from the tray, update and factory reset leave no process behind.
- Windows first, then Mac (microphone and screen permissions) and Linux.

## Cost and stopping points

A second hidden page uses extra memory while Dash is on; measure it at step 4. It
is only recovered if the main window can later be unloaded when closed, which is
a separate piece of work because normal chats and terminals still live there.

Steps 1 and 2 are low risk and useful alone. Step 3 decides the project: if the
two stores cannot be kept fully apart, stop there. The fallback is crash recovery
in the main window.
