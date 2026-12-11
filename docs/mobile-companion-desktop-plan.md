# Mobile companion — desktop-side implementation plan

Companion to `docs/mobile-companion-app.md` (the product plan) and
`.spacron/memory/mobile-companion-plan.md` / `remote-invoke-seam-gap.md`.
This file covers only **what the desktop app must gain** before the phone app
is useful, in build order. Nothing here is built yet.

## What already exists (no work)
- `/pty` WebSocket protocol: terminals reach a phone with zero new server code.
- `token.<TOKEN>` subprotocol auth + `--cert/--key` TLS in `spacron-server`.
- Agent status data (done/working/blocked) and `report_status` inbox moments.
- Remote UI: `RemoteStatus.tsx`, `RemoteSetupWizard.tsx` (no QR yet).

## What is missing
Chat threads, agents, tasks and the inbox live in desktop frontend stores
(`stores/orchestrator.ts`, inbox service), not in `spacron-server`. A phone
cannot see them until the desktop exposes them.

## Phase D1 — Phone link gateway (blocks everything)
- New Electron-main module `electron/phoneLink/` (Node `https` + `ws`): TLS
  WebSocket listener, off by default, fixed port, LAN + Tailscale interface.
- Auth: per-phone token via `token.<TOKEN>` subprotocol, constant-time check,
  tokens in the desktop secret store; self-signed cert generated on first use.
- Allowlist-only mobile API (never arbitrary `invoke`): `agents.status`,
  `threads.list`, `thread.history`, `thread.send`, `thread.stop`, `thread.new`,
  `inbox.list`, `approval.answer`; live `event` frames.
- The frontend owns the data, so the gateway forwards requests to the webview
  via Tauri events and relays replies; add a small `services/phone-link.ts`
  that answers from the stores and pushes store changes out as events.
- Tests: token rejection, allowlist rejection, reconnect, request/reply routing.

## Phase D2 — Settings → Phone + QR pairing
- New settings section: enable toggle, port, "Pair a phone", paired devices
  list (rename, revoke).
- QR payload: LAN address(es), Tailscale name, port, fresh per-phone token,
  cert fingerprint. Add a QR renderer dependency (small, desktop-only).
- Revoke deletes that phone's token only.

## Phase D3 — Push alerts
- Store each phone's Expo push token at pairing.
- On finished / needs input / failed (same hooks as the inbox and
  `report_status`), call the Expo Push service from the desktop. Short text,
  never code or secrets.
- Per-phone alert settings and quiet hours in the settings section.

## Phase D4 — Info endpoints
- `tasks.list` / plan progress, `usage.limits`, `automations.runs`,
  phone-safe `settings.get/set` subset.

## Phase D5 — Laptop-off mode (optional, large)
- Server-side thread state and a phone registry on `spacron-server` so box
  chats and box alerts work with the laptop closed. Orchestrator is frontend
  TypeScript today, so this means moving minimal thread state server-side.

## Risks
- Reliable phone→laptop reach over Wi-Fi and Tailscale with pinned TLS: ship
  D1+D2 as a spike first and verify on a real phone before building more.
- Firewall prompts on Windows when the listener first binds.
- Keep `Cargo.toml`/`tauri.conf.json` edits minimal (release pipeline depends
  on them); the phone app lives in a separate `mobile/` Expo folder.

## Verification
- D1/D2: pair over Wi-Fi by QR, switch to cellular via Tailscale, reconnect.
- D3: with the phone app closed, an agent finishing yields one notification.
- Unit tests for the gateway auth and allowlist; no UI changes to existing
  desktop screens beyond the new settings section.

## Suggested first step
Build D1 + D2 together as a connectivity spike with a throwaway phone client
that only lists `agents.status`.

## Status

- D1–D4 done (gateway, pairing, push alerts, info endpoints).
- Phone app: `mobile/` (Expo SDK 54). Pairing by QR, agents/tasks/usage/alerts, push registration. Needs a dev-client build for real pairing: RN's WebSocket cannot pin the gateway's self-signed cert (see `mobile/src/client.ts` `socketFactory`).
- **D5 (laptop-off) not implemented — needs a decision.** The orchestrator and thread state are frontend TS, and `spacron-server`'s allowlist covers only `fs_*`, `workspace_git_*`, `lsp_*`, `workspace_info`. Laptop-off would need (1) minimal thread/task state moved server-side, (2) a phone-token registry and Expo push sender on the server, (3) the gateway protocol served from `spacron-server`. Suggest first doing only (2)+(3) for box agents' finished/needs-input events, which avoids moving the orchestrator.

## Status update — D5 first step and pinning
- **D5 step 1 done (server side only):** `spacron-server` keeps a phone push registry (`.spacron/phone-push.json`, RPC `box_phone_register` / `box_phone_unregister`) and sends an Expo push when a box agent reports done / needs_input / failed (`src-tauri/src/remote/phone_push.rs`). Unit-tested. **Not yet wired:** the desktop does not forward a phone's push token to the box, so nothing registers yet. Full laptop-off mode (thread state and the gateway on the server) is still not built.
- **Cert pinning:** native pinning socket in `mobile/modules/pinned-socket` (OkHttp / URLSession), used via `mobile/src/socket.ts`. Written but never compiled or run; needs a dev-client build.
