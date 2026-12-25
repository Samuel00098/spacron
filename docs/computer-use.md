# Computer use — design

Status: **Phases 1–4 built on Windows (2026-09-23); macOS (phase 5) not started. See the "as built" sections.** Written 2026-09-23.
Companion to [agent-browser.md](agent-browser.md). Settles the "control my
laptop" pillar that [browser-pillar-spike.md](browser-pillar-spike.md) split off
and [orca-feature-gap.md](orca-feature-gap.md) #45 lists as "big, and a security
cliff".

## Summary

Let agents — CLI agents *and* the orchestrator — see and operate desktop
applications: list windows, read what is on screen, click, type, press keys,
scroll. Built natively in Rust inside the Tauri app; **no Electron move** (Orca
is Electron and still needed native helpers per OS for this).

The feature is modelled on the **emulator tools**, which already solve the same
shape of problem for a phone screen: one set of Rust handlers, served to CLI
agents over `spacron-mcp` and called in-process by the orchestrator, with
normalized coordinates and screenshots written to files.

What makes it different from the emulator is that the target is the **user's
real machine**. The consent model, scope boundary and kill switch below are not
polish — they are the feature, and they land before any input tool ships.

Scope: **Windows first** (the development machine). macOS is phase 5. Linux is
not planned (Wayland blocks input synthesis by design).

---

## Tool surface

All names are prefixed `desktop_`, served identically to CLI agents (MCP) and
the orchestrator (in-process).

### See

| Tool | Args | Returns |
|---|---|---|
| `desktop_list_windows` | — | visible top-level windows: `id`, title, process name, bounds, focused. Of Spacron's own windows only the main one is listed (Windows only). With `desktop: true` also the taskbar's apps (pinned and running, with the id that opens each) and corner icons (Windows only), and the names on the desktop. |
| `desktop_ui_tree` | `window`, optional `depth`, `filter` | the window's **UI Automation tree as text**: role, name, value, state, and a short ref (`e12`) per element. Password-field values are always redacted. |
| `desktop_screenshot` | `window` (or `screen: true`) | CLI agents: the image (MCP image content). Orchestrator: a file path (see "No vision"). |
| `desktop_find` | `window`, `text` or `role` | refs of matching elements, so the model does not pull the whole tree to find one button |
| `desktop_annotate` | `window`, `annotations` (or `clear`), `duration_ms` | draws temporary click-through circles, boxes, arrows, or labels over a granted window without clicking |

### Act

| Tool | Args | Notes |
|---|---|---|
| `desktop_click` | `window` + (`ref` \| `x`,`y`), `button`, `double` | `ref` preferred: uses UIA `InvokePattern`/`TogglePattern`/`SelectionItemPattern` when the element supports it (no pointer move needed, immune to DPI and overlap), else a synthesized click at the element's centre. `x`,`y` are **normalized 0–1 within the window**, like `emulator_tap`. |
| `desktop_type` | `window`, optional `ref`, `text` (≤ 4096 chars) | Focus + synthesized keystrokes, one letter at a time. With `replace`, `ValuePattern` clears the field first, and sets the whole value only when the control is not a text field or cannot take the keyboard. Refused on password fields. |
| `desktop_key` | `window`, `keys` (e.g. `ctrl+s`, `enter`) | Refuses a small blocklist: `win+l`, `ctrl+alt+del`, `alt+f4` on windows it was not granted, and the kill-switch combo. |
| `desktop_scroll` | `window`, optional `ref`, `dx`,`dy` | `ScrollPattern` when available |
| `desktop_drag` | `window`, from/to (ref or normalized x,y) | |
| `desktop_focus_window` | `window` | brings a **granted** window to the foreground |
| `desktop_actions` | `window`, `actions` (1–12 steps) | chains `focus`, `click`, `type`, `key`, `scroll`, `drag` and `wait` in one tool call; reads the window once at the end and still pauses before any risky step |

Deliberately **not** included in v1: launching applications (agents already have
`run_command`/shell for that, with their own approval path), clipboard read
(silent exfiltration channel), and whole-screen input without a window.

### Why window-relative, ref-first

- **DPI.** The removed native preview overlay failed at 125%/150% scaling
  because pixel maths was done in the wrong space
  ([browser-pillar-spike.md](browser-pillar-spike.md), "Bounds and DPI").
  Refs resolved through UIA never touch pixels, and window-relative normalized
  coordinates are converted in exactly one place in Rust with per-monitor DPI.
- **Scope.** Every input call names a window, so the grant check (below) is a
  lookup, not a guess about what is under a pixel.
- **Reliability.** Patterns act on the element, not on whatever happens to be
  painted at a coordinate this frame.

---

## Architecture

```
CLI agent ──MCP──► spacron-mcp (mcp/mod.rs) ─┐
                                              ├─► desktop::handlers ─► grants / lease ─► platform backend
Chat ──invoke('mcp_call_desktop_tool')───────┘        (one copy)                         (Windows: UIA, xcap, SendInput)
```

- **`src-tauri/src/desktop/`**
  - `mod.rs` — the handlers, argument parsing, and `ORCHESTRATOR_DESKTOP_TOOLS`.
  - `grants.rs` — consent state and the scope check (below).
  - `lease.rs` — the single input lease.
  - `windows.rs` — backend: window enumeration (`EnumWindows`), UI Automation
    (`IUIAutomation` via `windows-rs`; new features: `Win32_UI_Accessibility`,
    `Win32_UI_Input_KeyboardAndMouse`, `Win32_UI_WindowsAndMessaging`,
    `Win32_UI_HiDpi`), input (raw `SendInput`), capture (`xcap`).
  - `macos.rs` — phase 5 (AX API, `CGEvent`, ScreenCaptureKit).
- **`mcp/mod.rs`** — registers the `desktop_*` tools and routes to
  `desktop::handlers`, passing the caller's agent identity (from its
  `agent_token`) so grants are per agent.
- **`call_desktop_tool`** — the in-process entry for the orchestrator, same
  pattern as `call_emulator_tool`: same handlers, JSON-RPC envelope unwrapped,
  screenshot intercepted to a file.
- **UI** — the grant card, the control indicator, the kill switch, and the
  Settings section. Frontend in `src/lib/components/…` and a small store.

Only `src-tauri` changes are platform-specific; everything above the backend
trait is shared.

---

## Safety model

An agent that can synthesize input can click anything, including Spacron's own
approval buttons, a password manager, or "Send" in the user's email. The model
below is designed to stay safe **even if the agent is adversarial** (for example
after reading a prompt-injected web page or document).

### 1. A switch and a grant

- **Global setting** `Allow computer use` (Settings → Agents). On by default;
  switching it off is remembered. While off, the `desktop_*` tools are **not registered at all**: not in MCP
  `tools/list`, not in the orchestrator's tool defs. An agent cannot ask for
  something it cannot see.
- **Per-session grant.** Even with the setting on, the first `desktop_*` call
  from an agent session or chat conversation raises a **grant card** in Spacron
  (and an inbox entry + soft chime for background agents, styled per the
  [notification-card-design note](../.spacron/memory/notification-card-design.md)).
  The call blocks until the user answers or 120 s pass (then it fails with "not
  granted", which the agent sees as a normal tool error).

### 2. The grant is scoped to windows

The card shows the agent's name, the reason it gave (a required `reason` arg on
the first call), and a window picker:

- **This window only** (default): the window the agent asked for.
- **These windows**: multi-select from `desktop_list_windows`.
- **Read only**: see tools allowed, act tools refused.

Duration: **this turn** (default for the orchestrator) or **this session /
conversation**. Never "forever", and grants never persist across app restarts.

A grant binds to `(window handle, process id, process image path)`. If the
window closes, the grant is gone; a new window from the same app needs a new
grant. **Every** act call re-checks, just before input is injected, that:

1. the target window is granted to *this* caller;
2. it is the foreground window (after `desktop_focus_window` if needed) — if
   focus was stolen, the call fails instead of typing into whatever took focus;
3. for coordinate clicks, the window at that screen point (`WindowFromPoint`,
   root owner) *is* the target — so a popup from another app lying on top
   cannot receive the click.

**Full access does not skip the grant.** It is the same rule risky app commands
already follow: the user chose a click before these run. An agent's own "Full
access" mode is not enough; two settings for computer use itself are:

- The computer agent (the pill) has its own, on by default: `agent-pill.ts` then
  answers the grants of its own chat and voice call.
- **Settings > Agents > Computer use > Full access** (`computerUseFullAccess`, off
  by default) covers every other agent and chat in the app.
  `computer-use-access.ts` answers their grants, and the chats no longer ask about
  each `desktop_*` tool. Switching it off withdraws what it allowed.

The grant is still recorded, listed and withdrawn like any other, and §3-§5 still
apply. Neither setting answers a confirmation marked `sensitive`: money, passwords,
card numbers and account access (`is_sensitive_action`), by mouse or keyboard. See "The payment stop" below.

**The payment stop** (`payments.rs`) weighs three kinds of evidence:

- *Words* on the control, in about 25 languages, and a price on a button.
- *The page is a card form* (it has a card number, expiry or CVV box): every button
  asks, except plainly harmless ones such as Back or Cancel. This is what catches
  wording no list has.
- *The address or title says checkout*: weaker, so only next-step, unnamed and
  money buttons ask, and Enter in a box other than a search box.

The page is read only in browsers, and only when the control could matter. Limits:
a step with unlisted words, no price, no card box and an ordinary address (a saved
card in one click) still gets past it.

**macOS and Linux** read the control through the Accessibility API and AT-SPI
(`unix.rs`, `atspi_read.py`; Linux needs `python3-gi` and `gir1.2-atspi-2.0`).
A browser spot that cannot be read asks; in other apps it is let through.
Password boxes that are recognised refuse typing, as on Windows. This code has
only been type-checked and tested with stand-ins, not run on a real Mac or Linux
desktop.

### 3. Never-targetable

Refused regardless of grants, and filtered out of `desktop_list_windows`:

- **Spacron's own windows**, except the main one on Windows: the pill (with its
  Allow buttons), sign-in windows and pop-ups. Otherwise an agent could approve
  its own cards. In the main window (`check_own_app` in `win.rs`) clicks, typing
  and drags are refused on anything inside an element with the CSS class
  `user-only`, and in terminals (`xterm`), where other agents ask their own
  permission questions. **Give that class, and a `role` with a label so it stays
  in the accessibility tree, to every new control that grants access or holds a
  key**; `agent-ok` takes a control inside back out. What cannot be checked is
  refused. Digits need a focused text field, because the chat reads a bare digit
  as the answer to a permission question, and `/permissions` cannot be typed.
  macOS and Linux have no such check, so there the whole app stays hidden.
- Credential and security surfaces: Windows Security, credential prompts
  (`CredentialUIBroker`), Task Manager, `consent.exe`, and a user-editable
  process denylist (password managers pre-filled).
- UAC and the secure desktop are unreachable by design; that stays true.

Password fields (UIA `IsPassword`) are never typed into and their values are
never returned.

### 4. One controller at a time

There is one mouse and one keyboard focus. An app-wide **input lease**:

- the first act call takes it; it is held until the grant ends or 30 s pass
  with no act call;
- a second agent's act call fails fast with "the computer is being controlled by
  <agent>" (it can retry); see tools do not need the lease;
- the lease holder is shown in the control indicator.

### 5. Visible and stoppable

- **Agent cursor** while a lease is held: a click-through, always-on-top overlay
  on the granted window with a cursor like the agent browser's, and no banner or
  frame (removed at the user's request; the grant prompt and Settings name the
  stop shortcut). It glides to the spot, then the act runs with a ripple. Acts without a
  spot of their own show it too, without waiting for it: keys and text at the
  focused control, a window brought to the front at that control or its middle.
  It is only drawn; the user's real pointer is separate. Positions are sent as fractions of the window.
- **Kill switch**: a global hotkey (default `Ctrl+Alt+Esc`, rebindable) that
  revokes *every* grant and releases the lease immediately. Also a Stop button on
  the grant's activity row.
- **User takes over**: real (non-injected) mouse or keyboard input from the user
  while a lease is held pauses control for 5 s and fails in-flight act calls
  with "the user is using the computer". Detected with low-level hooks that
  check the `LLMHF_INJECTED` / `LLKHF_INJECTED` flags. The user should never
  have to fight an agent for the mouse.
- **Rate limit**: at most ~10 act calls per second per caller; bursts beyond
  that fail. Keeps a runaway loop from outpacing the user's reaction time.

### 6. Audit

Every act call is an activity row (orchestrator) or an agent-activity entry
(CLI agents): tool, window title, ref or coordinates, and for clicks a small
before-screenshot saved to the temp screenshot dir. "What did it click?" always
has an answer.

### 7. Untrusted screen content

Text from `desktop_ui_tree` is data written by whatever app is on screen,
including web pages and emails. Results are wrapped as untrusted content, and the
orchestrator's taint gate from [agent-browser.md](agent-browser.md) §3 applies:
after reading a window of another app, `run_command` and file writes ask for the
rest of the turn.

### Remote workspaces

Desktop tools act on the machine running the Spacron app. A CLI agent running on
a remote workspace box must not be able to drive the user's laptop through the
relay, so the tools are refused for callers whose session is remote
([remote-invoke-seam-gap note](../.spacron/memory/remote-invoke-seam-gap.md)).

---

## Orchestrator access

### No vision: the UI tree is its eyes

> **Update 2026-09-24:** the chat now attaches screenshots for models that accept images (see `.spacron/memory/orchestrator-vision.md`). The UI tree stays the primary way to read and act on a window; the rest of this section still describes text-only models.

No provider path in this repo sends images to the model
([orchestrator-emulator-tools note](../.spacron/memory/orchestrator-emulator-tools.md)).
So for the orchestrator:

- `desktop_ui_tree` / `desktop_find` are how it *sees*. Most native Windows apps,
  Office and Electron apps expose a usable UIA tree. Games, canvas-heavy apps and
  some custom-drawn UIs do not; for those the orchestrator should say it cannot
  see the window rather than click blind.
- `desktop_screenshot` is intercepted like `emulator_screenshot`: written to
  `<temp>/spacron-screenshots/`, result is the path plus "you cannot see this;
  it is for the user". Never base64 in the transcript.
- CLI agents (Claude Code etc.) *do* have vision, so over MCP the screenshot
  returns real image content.
- Adding a vision path to the providers later would make coordinate clicking
  useful for the orchestrator too; the screenshot interception is the one place
  to change.

### Wiring (the "four lists" rule)

1. `desktop/mod.rs` — `ORCHESTRATOR_DESKTOP_TOOLS` and the match in
   `call_desktop_tool`; Rust test that the allowlist matches the served tools
   (copy of `orchestrator_allowlist_matches_the_served_emulator_tools`).
2. `brain-tools.ts` — `BrainToolName`, `BRAIN_TOOL_DEFS`, read/write sets,
   `brainToolProfile`: **ask/plan modes get the see tools only; act tools only in
   Full/Default**, and all of them only when the global setting is on.
3. `agent-transport.ts` — `definitions` (coordinates use `dec`, not `num`, or
   every non-corner click is rejected).
4. `stores/orchestrator.ts` — executor case; act tools in the `mutating` list;
   the grant card replaces the normal approval card for `desktop_*` (the grant
   *is* the approval), so `approvalRuleKey` "always allow" does not apply to
   them.

Act tools are write-class, so they run sequentially — the same reason
`emulator_tap` is.

---

## Phases

| Phase | Scope | Done when |
|---|---|---|
| **0 — Spike** (½ day, throwaway branch) | enumerate windows, UIA tree of Notepad, `InvokePattern` a button, `SendInput` a click at 100% and 150% scaling, capture a window | all five work on Windows 11; numbers noted here |
| **1 — See** | `desktop_list_windows`, `desktop_ui_tree`, `desktop_find`, `desktop_screenshot`; setting; grant card (read-only grants); never-targetable filter | an agent can describe what is in a granted Notepad window; Spacron's windows never appear |
| **2 — Act** | click/type/key/scroll/drag/focus; window-scoped grants; foreground + hit-test checks; lease; indicator; kill switch; user-takeover pause; rate limit; audit | an agent edits and saves a file in Notepad; the kill switch stops it mid-type; a second agent is refused the lease |
| **3 — Orchestrator** | the four lists; screenshot-to-file; taint gate | Chat completes the Notepad task through the UI tree only |
| **4 — Hardening** | denylist editor, grant history in the inbox, per-app notes on UIA coverage | — |
| **5 — macOS** | AX API, `CGEvent`, ScreenCaptureKit; Accessibility + Screen Recording permission onboarding | parity with phase 3 on macOS |

Security review (per [SECURITY.md](SECURITY.md)) is a gate between phase 1 and 2,
not after phase 4.

## Phase 0 spike results (2026-09-23)

Throwaway Rust program (`windows` 0.61 + `xcap` 0.9.8), run on Windows 11 at
**125% scaling (DPI 120)**, single 2560×1440 display. Target: a WinForms test
window the spike launched itself (textbox, button, status label), once
**DPI-unaware** (bitmap-scaled by Windows, window DPI 96) and once **DPI-aware**
(window DPI 120). The spike process ran per-monitor-v2 DPI aware. No input went
to any real app.

| Check | Unaware target | Aware target |
|---|---|---|
| Enumerate windows (`EnumWindows`, visible, uncloaked, titled) | 15 windows in 5.7 ms | — |
| UIA tree, 10 elements (`ControlViewWalker`, uncached) | 224 ms | 116 ms |
| `IsPassword` read on the textbox | ✓ | ✓ |
| `InvokePattern` on the button (no pointer, no focus) | ✓ label → "clicked 1" | ✓ |
| `ValuePattern.SetValue` + read back | ✓ 22 ms | ✓ 21 ms |
| UIA rect → window-normalized → pixels round-trip | exact | exact |
| `WindowFromPoint` root at the click point == target | ✓ | ✓ |
| `SendInput` absolute click (virtual-desk 0–65535) | ✓ label → "clicked 2" | ✓ |
| `LLMHF_INJECTED` seen by a `WH_MOUSE_LL` hook | 2/2 events flagged | 2/2 |
| UIA `SetFocus` + `SendInput` Unicode typing (incl. `✓`) | ✓ exact | ✓ exact |
| `xcap` window capture | 500×314 in 59 ms, correct pixels | 396×250 in 50 ms |
| `SetForegroundWindow` from a background process to another window | ✓ in 151 ms (2/2 runs; ALT workaround never needed) | |

**Verdict: phases 1–3 are feasible on Windows with no native helper binary.**
Findings that change the design:

- **Use raw `SendInput`, not `enigo`, on Windows.** The input code was ~40
  lines, and we need direct control of the flags anyway. `enigo` can be
  reconsidered for macOS.
- **UIA is slow cross-process** (~12–20 ms per element, uncached). A real app
  with hundreds of elements would take seconds. `desktop_ui_tree` must use a
  `CacheRequest` (`BuildUpdatedCache`) and a depth limit from the start.
- **The capture rect and the DWM frame rect differ by a few pixels**
  (507×316 frame vs 500×314 capture). Normalized coordinates must be computed
  against one rect for both screenshot and input, or a click chosen from a
  screenshot lands a few pixels off. Crop the capture to
  `DWMWA_EXTENDED_FRAME_BOUNDS`.
- **Patterns first is confirmed.** Invoke/Value worked on a window that was not
  focused and needed no pointer movement. Synthesized input is the fallback.
- **The user-takeover pause is buildable.** The low-level hook tells injected
  from real input.

Not covered, and to check in phase 1–2 before relying on it:

- **Foreground lock under real conditions.** The spike launched both windows, so
  it held foreground rights. When the user is in another app, Spacron may not;
  keep the ALT-key fallback and fail the call if focus is not obtained.
- **UIPI:** input to an elevated (admin) window is silently dropped from a
  non-elevated Spacron. Detect it (compare integrity levels) and refuse with a
  clear message.
- 150%/200% scaling, multiple monitors with mixed DPI, and real apps (Notepad,
  Office, Electron apps, browsers) for UIA coverage.
- macOS.

## Phase 1 — as built (2026-09-23)

CLI agents only; the orchestrator is phase 3.

| Piece | Where |
|---|---|
| Handlers, grants, formatting, tool schemas | `src-tauri/src/desktop/mod.rs` |
| Windows backend (enumeration, cached UIA walk, `xcap` capture) | `src-tauri/src/desktop/win.rs` |
| MCP wiring (listed only while on; identity; dispatch) | `src-tauri/src/mcp/mod.rs` (`tools/list`, `handle_tool_call`) |
| Commands | `mcp_computer_use_supported`, `mcp_set_computer_use`, `mcp_desktop_grant_respond` in `commands/mcp.rs` |
| Setting + push + request queue | `computerUse` in `stores/settings.ts`; `stores/computerUse.ts` |
| Permission dialog | `components/shared/DesktopGrantHost.tsx` (mounted in `App.tsx`) |
| Settings row | Settings → Agents → Computer use |

Differences from the design above:

- **Grants are per session, not per turn.** A CLI agent has no turn boundary
  Rust can see; "this turn" arrives with the orchestrator in phase 3.
- **Two grant kinds only:** the window list, and one window. The dialog is
  Allow / Don't allow; the multi-window picker waits for phase 2, where scope
  matters more.
- **A declined request is remembered for the session**, so an agent cannot
  re-raise the same dialog in a loop.
- **Callers must be identified** — by their connection token, or by passing
  `SPACRON_AGENT_TOKEN` as `agent_token`. An anonymous call is refused, because
  a grant has to belong to a session that can end.
- **No element refs yet.** `desktop_ui_tree` prints each element's centre as
  window-normalized `@x,y`; refs that act tools can target come with phase 2.
- **Also hidden:** the shell's own windows (desktop, taskbar) and tool windows
  (overlays), matching what Alt-Tab shows.
- Tree walks are bounded (default depth 12 / 600 elements / 8 s; `desktop_find`
  40 / 5000 / 12 s) and UIA calls time out after 2 s connect / 5 s transaction,
  so a hung app cannot stall an agent.

## Phases 2 and 4 — as built (2026-09-23)

Act tools: `desktop_focus_window`, `desktop_click`, `desktop_type`,
`desktop_key`, `desktop_scroll`, `desktop_drag`. All UIA work and all input run
on one long-lived worker thread (`win.rs`, "The UI Automation worker"), which
is what keeps element refs alive between calls and makes acts sequential.

What each act goes through, in order:

1. **Control grant** for that exact window (a separate dialog from "see";
   control implies see, not the reverse).
2. **Rate limit**: 10 acts per second per caller.
3. **Wait for the user**: if real (non-injected) mouse or keyboard input
   happened in the last 1.5 s, wait up to 5 s for quiet, then refuse.
4. **Input lease**: one caller at a time; released after 30 s idle, when the
   caller's grants end, or by the stop shortcut.
5. **Indicator** shown over the window (`desktop/indicator.rs`,
   `static/desktop-indicator.{html,js}`).
6. **Backend checks** right before input: same process still owns the window;
   not elevated (UIPI would drop the input silently); brought to the front via
   `AttachThreadInput` if needed; for pointer input, the window a real click
   would reach is the target (or its own dialog or menu); for keys, keyboard
   focus is in the target and not in a password field.
7. **Activity log**: memory ring (Settings shows the last 20) plus
   `%APPDATA%/spacron/computer-use-activity.jsonl`. Typed text is logged by
   length only.

Refs: `e…` from `desktop_ui_tree`, `f…` from `desktop_find`; each walk replaces
only its own kind for that caller and window, so a search does not invalidate
the tree the agent is reading. Clicking a ref uses Invoke / Toggle /
SelectionItem / ExpandCollapse when the element supports one (no pointer, no
focus needed), else a real click at its centre.

Typing goes letter by letter (about 12 ms each; longer text speeds up, at most
about 4 s in all). Permission and foreground are checked at every step, focus
every few letters and after Enter or Tab. It waits while the user uses the mouse
or keyboard, and stops with the number of letters typed if the user moved to
another field or stays busy. The agent browser types the same way
(`typingPace` in `AgentCdpController.ts`, at most about 20 s per field).

Phase 4 (hardening) shipped with it: a user-editable **blocked apps** list,
**current permissions** with Withdraw, and **recent actions**, all in Settings →
Agents → Computer use.

**Security review before shipping (self-review, 2026-09-23).** Found and fixed:

- *Critical:* the hit-test skipped **all** of Spacron's windows (to see through
  the indicator), so a coordinate click over Spacron's own window, such as a
  permission dialog, would have passed the check and landed on Spacron. It now
  skips only click-through windows, which the indicator is and Spacron's main
  window is not.
- "Same process" was accepted as the target for clicks and focus, so a second
  window of the same app (another browser window) could receive input. Now only
  the window itself, windows it owns (its dialogs), and its popup menus count.
- Ctrl+V / Shift+Insert would paste the user's clipboard into an agent-controlled
  app; paste is refused (use `desktop_type`).
- `desktop_key` did not check where keyboard focus was; it now runs the same
  focus check as typing.
- The spike's ALT-key trick for the foreground lock sent an ALT press to
  whatever app was in front, which is input to an ungranted window, and it did
  not even work under a real foreground lock. It was replaced with
  `AttachThreadInput`.

A second reviewer should still go over `win.rs` ("Acting") and the grant flow;
this review was done by the same agent that wrote the code.

Verified on Windows 11 at 125% scaling with an opt-in test
(`real_acts_drive_a_test_window`) that drives a throwaway WinForms window
through the full tool path: invoke by ref, checkbox toggle, typing `héllo ✓`,
a key press, ValuePattern replace, a real pointer click at normalized
coordinates, and the refusals (password field, Alt+F4, stale ref, second caller
while the lease is held). **Not yet seen in the running app:** the indicator
window, the permission dialogs, the Settings panel, and the stop shortcut
(unit-tested with a stand-in; the real `RegisterHotKey` path has not been
pressed by a person). Also untested: elevated targets, multiple monitors,
150%+ scaling.

## Phase 3 — as built (2026-09-23)

The chat has the same ten `desktop_*` tools, through `mcp_call_desktop_tool`,
which calls the same `desktop::call_tool` as MCP — same dialogs, lease, checks
and log.

- **Offered only while computer use is on** (and the platform supports it):
  `setDesktopToolsAvailable` in `brain-tools.ts` gates the prompt tool list,
  the native tool list and `brainToolProfile`. Ask/plan modes get the see
  tools; only full mode gets the act tools.
- **Per-turn identity.** Each turn calls with `chatId = "<thread>:<turn id>"`,
  so a permission given during one reply cannot carry into the next, and the
  store's turn `finally` calls `mcp_desktop_end_chat_turn`.
- **The permission dialog is the approval.** Desktop tools never raise the
  normal approval card; they are not in the store's `mutating` list.
- **Taint rule.** After `desktop_ui_tree` or `desktop_find` in a turn, results
  come wrapped in `<untrusted_app_content>`, and `write_file`, `edit_file` and
  non-read-only `run_command` ask for the rest of the turn in every access
  mode. A conversation "always allow" rule does not cover them.
- **No vision:** screenshots are written to `%TEMP%/spacron-screenshots/` and
  the model is told to read the tree instead (same contract as
  `emulator_screenshot`).

### Computer agent (the pill)

A small pill at the top of the screen, above every app. The title bar's Computer
agent button (`ComputerAgent.tsx`) shows or hides it. The user types a task in
it, dictates one with its microphone (or Alt+Shift+Space), or presses its voice
agent button to talk. The agent they picked does the task;
progress, questions and the final answer show in the pill, and Spacron itself
never opens. The agent, model and switches are in Settings > Computer agent
(`ComputerAgentSettingsPane.tsx`).

- **Who does what.** `src/lib/services/agent-pill.ts` decides everything: voice,
  the task, what is shown. `electron/native/agentPill.ts` only draws that state
  (`static/agent-pill.*`) and sends back the
  id of the button that was pressed, with the typed text. Its window can take
  focus only while it shows the text box, never while an agent works.
- **Name.** The agent is called Dash unless the user renames it in Settings > Computer
  agent (`services/computer-agent-name.ts`). The pill, the voice and the task's
  first message use that name.
- **Without an agent.** Common simple things are done at once: open a
  website (apps and folders are not: the agent opens them on screen through the taskbar search, so the cursor moves and types like a person), search Google, YouTube and a few others, switch to, minimise, maximise or
  snap a window, change the volume, play, pause or skip, and lock the computer.
  `services/quick-commands.ts` reads the words with fixed patterns, no model, and
  only a whole sentence with one clear meaning counts; `desktop/win/quick.rs` does it
  (`desktop_quick_action`). Two steps, an unknown app, a failure, or words that may
  answer the agent's question all go to the agent instead. Only what the user types
  or dictates is read this way, not what a voice call hands over. On Mac and Linux
  only websites and searches work; the rest goes to the agent.
- **In a call** the pill shows the end of what is being said, and under it one line
  each (`rows`) for the window being seen and how the task goes.
- **Speed.** With full access, the pill looks at the screen (open windows, the taskbar,
  what is on the desktop, and the controls of the window in front) when it appears, gets focus or starts listening.
  `runPillTask` looks again (1.2 s at most, else the earlier look) and sends both
  with the task; until then nothing leaves the computer. Click and type steps in
  `desktop_actions` can give `find` (a control's name) instead of a ref and wait up
  to 4 s for it, so a whole job can be one call. Risky controls found that way
  still ask for confirmation.
- **Place.** Dragging the pill by its grip or top line and letting go puts it at
  the nearest of nine places (corners, edges, middle) on that screen. The
  Electron side reports the place and `agent-pill.ts` saves it. At the bottom the
  text opens above the strip, elsewhere below it.
- **Dictation** starts the task by itself a moment after the user stops talking;
  no Enter. The words show in the strip as they are spoken.
- **Started early.** While the pill is shown and computer use is on,
  `services/computer-agent-ready.ts` keeps the picked agent running with an empty
  chat, which the first task uses. Another agent, model or account replaces it;
  hiding the pill stops it.
- **With the window closed** the pill keeps working. Its logic is in the main
  window's page, so closing hides that window behind a tray icon
  (`electron/native/backgroundRun.ts`) unless Settings > Window says quit. A quit
  from the tray, a sleeping computer or a shutdown stops it.
- **The task** is a No Project chat (`services/computer-agent.ts`), neither
  opened nor listed (`fromPill`), with no Spacron notifications. "Open chat", or
  hiding the pill while it works, turns it into a normal one. The first message tells the agent to work as
  the user would: use the app that is open (its own shell only starts one that is
  not), click and type inside it, and carry on until the whole request is done. What is
  asked next continues that chat until the pill is cleared. Screenshots go to that
  agent's provider.
- **Permissions** are the ones above. The pill asks the window grants of its own
  chat, and `DesktopGrantHost` skips those. An agent CLI also asks before each
  MCP tool; the pill accepts that for Spacron's `desktop_*` tools only, because
  the window grant already guards them. Shell commands and everything else are
  still asked.
- **Full access** (Settings > Computer agent, on by default) starts the chat in the
  agent's own full-access mode, and the pill allows its window grants and
  remaining approvals by itself. Questions still show, a stopped task gets
  nothing more, and **enforced confirmation** (`kind: "confirm"`, never cached) pauses before risky clicks (Send, Post, Publish, Submit, Buy,
  Pay, Checkout, Delete, Uninstall, Sign out, security changes) and risky
  shortcuts (`Shift+Delete`, `Delete` on non-text items, `Ctrl+Enter` in
  mail/chat windows). Pressing `Ctrl+Alt+Esc` or **tapping Escape twice** while
  an agent controls the screen stops the task and withdraws every grant at once.
  Changing Full access applies from the next task. **Ask before risky actions**
  (`skipConfirm` on the choice, shown with Full access, on by default) turns that
  pause off for the pill's own tasks and calls, except for `sensitive` ones.
- **Gather first.** The task prompt and the call instructions tell the agent to
  collect everything the job needs, ask for what only the user knows in one
  message, and then work through without asking again.
- **Switching** the agent or model in Settings starts the new one at once; the
  unused chat of the old one is removed in the background.
- **Spacron's own windows** (all but the main one, see §3) are hidden from agents by name, and by the full path in
  `SPACRON_HOST_EXE`, which the Electron shell sets for the daemon (a dev build
  runs as `electron.exe`).
- **Speed.** Agents can chain 1–12 steps in one call via `desktop_actions` (with
  a single `window_after` read at the end) and highlight controls without
  clicking via `desktop_annotate` on the existing click-through overlay. For
  agent sessions a `desktop_*` action answers with the window's controls just
  after it (`window_after`), which saves a second call per step. Those refs
  replace the older `e…` ones. Chats and voice calls do not get this, because
  their app content must be marked untrusted. That answer leaves out positions
  and link targets and stops at 6.5 KB: Antigravity saves an answer over about
  8 KB to a file and needs another step to read it. Antigravity also reads the
  skill and a file per tool before its first call, so the pill's task tells it
  how to call them (`antigravityTools` in `computer-agent.ts`).
  Claude, Codex, Antigravity and OpenCode start pill tasks
  at low effort, as the work is many small steps; Settings > Computer agent >
  Thinking (`thinking` in `computer-agent.ts`) picks another level, and Fast
  mode (`fast`, off by default because it costs more) asks the provider for
  quicker answers. Windows are read with one round trip per parent, or one for
  the whole window in `desktop_find`, and empty layout boxes are left out of the
  printed tree (their refs are skipped, not renumbered). On Windows,
  moving the mouse without a button held delays a click only briefly and typing
  not at all; the user's clicks, scrolling and keys still make the agent wait.
  Development builds optimise the image crates (`src-tauri/Cargo.toml`), without
  which each screenshot takes about 7 seconds.
- **Colours** come from the app theme (`themeColors`); `agent-pill.html` mixes
  every shade from the background, text and accent colours.
- **Skydive-style view.** While an agent controls a window, a blue dot with a label (the current action) follows the real pointer (`desktop-indicator.js`, polled from `desktopIndicator.ts`). The pill adds "Slow connection" when a working task shows nothing new for 20 s. Cursor moves take 0.2 to 0.55 s. Opening apps and folders goes through the taskbar search on screen, and the task prompt plans multi-app jobs end to end and files the result.
- **Clicks under the pill.** While the agent works the pill lets clicks through,
  so it does not block the app below. Resting the mouse on it makes Stop
  clickable. On Linux it always takes clicks.

### Live Voice (Gemini Live)

With "See and control windows" on in the Live Voice settings, a Gemini Live
call gets the same tools (`src/lib/services/live-voice-desktop.ts`) under
`chatId = "voice:<uuid>"`; its grants end with the call.

- **The pill's voice agent.** `<LiveAgentVoice onScreenView>` in the title bar
  runs the same call without drawing anything, with no push to talk, on the
  provider, model and voice picked in Settings > Computer agent (until
  one is picked: Gemini first, and the tab names what is in use).
  Providers other than Gemini get no `desktop_*` tools and no pictures, only
  `send_to_agent`. The pill shows it, asks its questions and ends it. Starting it
  counts as "See and control windows"; Allow computer use and the per-window
  grant still apply. It cannot open apps itself, so its `send_to_agent` gives
  the task to the pill instead. `pillAgentState` tells the call when that agent
  finishes or asks something, and `agent_status` gives it the reply to say.
- **Live view.** `mcp_desktop_live_frame` returns a JPEG of one window. It is
  sent after every action and whenever the window changes, at most once a
  second (Gemini's limit). On the pill's voice call with Full access on, Gemini
  Live immediately starts watching the focused window on connect, and
  `desktop_actions` / `desktop_annotate` / single acts default to the watched
  window when `window` is omitted so short tasks finish in one turn. The
  repeating view never raises a dialog and stops when the permission or window
  goes. The pictures go to Google and are never written to disk.
- **Taint rule.** Once the call has seen a window, each `send_to_agent` opens a
  confirmation (not in the pill's call with Full access) and it can no longer
  approve an agent's permission request.
- **Enforced confirmation** before risky clicks and shortcuts runs in Rust for
  Live Voice calls too, pausing on the pill (or grant dialog) even in Full access, unless the user
  turned off **Ask before risky actions**. Payments and passwords always pause.

Four places must agree when a desktop tool is added (as with the emulator
tools): `desktop::SEE_TOOLS`/`ACT_TOOLS` (Rust), `brain-tools.ts` (name union,
defs, sets, profile), `agent-transport.ts` (`definitions`), and the executor
case in `stores/orchestrator.ts`.

## Testing

- **Unit (Rust):** grant scope checks, lease hand-off and expiry, key blocklist,
  normalized-to-pixel conversion at 100/125/150/200% scaling, never-targetable
  filter.
- **Integration (Windows, opt-in, `#[ignore]` by default):** drive Notepad
  through the real backend; assert the file contents.
- **Adversarial checks, run by hand before phase 2 ships:** try to click a
  Spacron approval card; type while focus is stolen by a popup; click through
  an overlapping window; keep acting after the kill switch; type into a password
  field. Each must fail with a clear error.

## Open questions

- Kill-switch default `Ctrl+Alt+Esc` — check for conflicts with existing
  Spacron shortcuts ([shortcut-key-matching note](../.spacron/memory/shortcut-key-matching.md)).
- Should a grant card be answerable from the mobile companion? Useful for
  background agents, but it lets a phone approve control of the laptop.
  Recommendation: no in v1.
- ~~`enigo` vs raw `SendInput`~~ — decided by the spike: raw `SendInput` on
  Windows.
