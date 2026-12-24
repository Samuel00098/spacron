# Phone + server: see chats while the laptop is closed (step 1 plan)

Status: plan only, nothing built. Written 2026-12-11.

## Goal

With a remote workspace (`spacron-server`) in use, the phone can open the same
chat view and see what the agents did, even when the laptop is closed or asleep.
Local stays the source of truth on each desktop; the server records and relays.

## What already exists (verified in code)

- `spacron-server` already runs chat-view agents on the box
  (`src-tauri/src/remote/acp_bridge.rs`), plus box agents, bots, automations and
  phone push (`box_agents.rs`, `bots.rs`, `automations.rs`, `phone_push.rs`).
  A turn in flight keeps running after the laptop disconnects.
- Server routes today: `/pty`, `/lsp`, `/tunnel/*`, and an invoke dispatch.
  Auth is a token (subprotocol), optional `wss://` via `--cert/--key`.
- Phone push already works from the box for box agents (`done` / `needs_input`
  / `failed`).

## The gap

1. **Events are not recorded on the box.** `acp_bridge::broadcast` sends agent
   events only to desktops connected right now. With the laptop closed they are
   dropped, so the transcript has holes. This is the core fix.
2. **Chats live only in the desktop.** The chat journal is in the desktop
   webview storage (`structured-chat/session-store.ts`, localStorage +
   IndexedDB), so another desktop or the phone cannot read it.
3. **The phone only speaks to the desktop gateway** (`electron/phoneLink/
   PhoneLinkServer.ts`, methods in `src/lib/services/phone-link.ts`). It has no
   way to dial the server.

## Design

### A. Server records every chat event (Rust, `src-tauri/src/remote/`)
- In `acp_bridge`, append each event to a per-chat journal on the box, e.g.
  `<workspace>/.spacron/chats/<chatId>.jsonl`, with a monotonically increasing
  `seq`. Write before broadcasting. Cap size and rotate like the desktop does.
- Keep a small chat index (`id`, title, project, phase, updatedAt) beside it.
- On desktop reconnect, the desktop asks "events after seq N" and fills the gap
  in its own journal. This also fixes lost output after a dropped link.

### B. Server read API for chats (new, read-only first)
- `chats.list`, `chats.history(id, afterSeq)`, `chats.subscribe(id)` over a new
  authenticated WebSocket route (e.g. `/chats`), same token scheme as `/pty`.
- Same JSON shapes as the existing phone-link methods so the mobile UI is
  reused unchanged. Reuse the field names in `phone-link.ts` (`chats.list`
  returns `{ id, title, phase, projectId, project }`).

### C. Phone connects to the server (mobile app)
- Extend the QR payload (`mobile/src/pairing.ts`): add an optional `server`
  entry `{ url, token, fingerprint }` next to the existing desktop hosts.
- `mobile/src/client.ts`: try desktop first; if unreachable, fall back to the
  server for read-only chats. Show a "Server (laptop offline)" badge.
- Sending messages from the phone is step 2, not step 1.

### D. Desktop: show the server in the pairing QR
- Settings → Phone adds the server URL and a phone-scoped token when a remote
  workspace is active. The phone token must be read-only and revocable,
  separate from the shell token.

## Decisions to make before building

- **Auth and encryption.** Chats on a server are sensitive. Require `wss://`
  (the server already supports cert/key) and refuse plaintext for the phone
  route. A phone-scoped read-only token, rotatable from the desktop.
- **What a "chat" is on the box.** Only chats whose agent runs on the box get
  recorded in step 1. Chats whose agent runs locally on the laptop stay local
  (a later step can upload their journals).
- **Retention.** Default cap per chat and total, configurable.

## Build order

1. Server: journal + seq in `acp_bridge`, with tests (an event with no client
   connected is still recorded; replay after seq N returns the right tail).
2. Desktop: on reconnect, fetch missed events and merge into the local journal.
3. Server: `/chats` read API with phone-scoped token.
4. Mobile: pairing payload, server fallback in `client.ts`, offline badge.
5. Desktop: QR includes the server entry; revoke control.

Step 1 alone already fixes lost output on a normal reconnect and is a safe
first commit.

## Not in step 1

Sending from the phone while the laptop is closed, running laptop-local chats
on the server, multi-desktop conflict handling, end-to-end encryption beyond
TLS, a cloud relay for hosts that cannot expose a port.

## Open questions

- Does the desktop already ask the box for missed events on reconnect? Not
  verified; check `src/lib/services/box-agents.ts` and the acp client before
  step 2.
- Is `wss://` the default when the wizard deploys a VPS, or only optional?

## Status: phone through the remote server (read-only)

Built after the plan above. Where it differs from the plan:

- **One journal per workspace, not per chat.** `acp_bridge` appends every chat agent event to `<workspace>/.spacron/chats/events.jsonl` with a single global `seq` (8 MiB cap, rotating).
- **Phone gateway** (`src-tauri/src/remote/phone_gateway.rs`), route `/phone` on `spacron-server`.
  - Phone devices live in `<workspace>/.spacron/phone/devices.json` (token stored only as a SHA-256 hash; shown once at pairing).
  - The box does not know chat titles, projects or rendered messages, so the desktop publishes a snapshot (`phone_publish`: chats plus the last 80 messages of each) to `<workspace>/.spacron/phone/snapshot.json`.
  - Methods: `ping`, `chats.list`, `chats.history`, `events.since`. Everything else is refused. Pushes: `chats.changed`, and `chat.tail` (assistant text only).
  - Admin commands (main token only): `phone_device_create`, `phone_device_list`, `phone_device_revoke`, `phone_publish`.
- **Pairing**: while a remote workspace is active, Settings → Phone adds `server: {url, token}` to the QR. The URL must be `wss://`; plain `ws://` is accepted only for private hosts (localhost, LAN, Tailscale `100.64/10` / `*.ts.net`), on both ends. Android builds allow cleartext for this.
- **Phone**: tries the laptop first, then the server, and re-checks the laptop every 60 s. In server mode the app says what a message will do.

Sending: a message to an existing chat while the laptop is off is queued on the box (`.spacron/phone/outbox.json`, shown in history as queued) and the desktop delivers it when it connects (on connect and every 15 s). The desktop republishes the snapshot every 15 s (deduped). The desktop now replays `acp_events_since` after a reconnect.

### Control from the phone (added 2026-12-24)

- **Permission.** Each server phone has `control`, off by default. Turn it on in Settings → Phone → Remote server phones (`phone_device_set_control`). It only takes effect over TLS, loopback or Tailscale; elsewhere the phone is told why and messages keep queueing.
- **What it adds.** `chats.send` and `chats.stop` act on the agent process on the server, and `chats.answer` answers its approvals and questions. `src-tauri/src/remote/chat_host.rs` learns each chat's state from the traffic passing through `acp_bridge`. Claude, Codex and ACP agents are covered.
- **Desktop first.** A connected desktop is nudged (`phone://outbox`) and has 3.5 s to take a message before the server delivers it.
- **History.** The server keeps what happened since the last publish in `.spacron/chats/hosted/` and lays it over the snapshot. A desktop that opens the chat again calls `acp_takeover`, adds the lines it missed (`missed-items.ts`), and resumes the conversation. A running turn is left to finish first.
- **Not covered.** pi, chats with no agent process on the server (also after a server restart), and questions only the desktop can show (secrets, some forms). Messages to those chats still queue.

Remaining limits: new chats, terminals and bots cannot be started through the server; the snapshot is only as fresh as the last desktop publish; nothing has been exercised on a real device or a real VPS.
