# Linked machines: plan

Goal: see every machine you own in one place, and let an agent on one start work
on another. Modelled on T3 Code's Environments (MIT, commit `8b1eb06a`).

Two different things, kept apart everywhere (UI, code, wording):

- **Route**: this app reaching a machine.
- **Link**: one machine's agents being allowed to act on another.

## 1. Every server says who it is (built)

`machine_info` on `spacron-server` (`src-tauri/src/remote/identity.rs`) returns a
permanent id, name, kind, OS and version. The id is a file in the user's config
folder (`spacron/machine-id`), so it survives restarts, address changes and a
different workspace. Limits: a disk image copied to two servers copies the id
too, and laptop/server/cloud is only detected on Linux.

## 2. Live status of all saved servers (built)

`remote_machine_probe` checks one server on its own short connection and tells
online, token refused and offline apart. `src/lib/services/remote-machines.ts`
checks all of them at once: when the Environments list opens, every 30 seconds
while it is visible, and on window focus. The active workspace is untouched and
there is still only one of those. Servers not yet updated show as online without
details.

## 3. Links (built: this PC to a server)

Set per server in Settings > Connections. Not built: linking one server to
another, and linking a server to this PC (the desktop app has no server to link
to; that would mean running `spacron-server` on it in the background).

- `link_offer` on the target (`src-tauri/src/remote/links.rs`) mints a one-use
  code (5 minutes). The PC (`src-tauri/src/commands/remote_link.rs`) swaps it on
  `/link` for its **own** token. The target's main token is never given to
  agents: it unlocks a shell.
- Target stores a hash of the token, the source's id and the access level. The PC
  keeps the token in the system keychain; no command returns it to the UI.
- One-way, never chained, ends after 30 days unused, revocable by the source and
  with the target's main token. There is no screen on the target listing the
  machines linked to it yet.
- Access: ask first (suggested), read-only, full. Enforced by the **target**: in
  ask mode it holds the request until this PC's user allows it, once, within two
  minutes. The answer comes over the same link, so ask mode guards against
  agents, not against someone who has stolen the PC's link token.
- Plain `ws://` only over loopback or Tailscale; otherwise `wss://`.
- A server must run this version before it can be linked.

## 4. `delegate_task` to a linked machine (partly built)

Built: agents on this PC pass `machine` to `list_agents`, `read_agent_output`,
`delegate_task`, `bounce_task` and `check_task`. Work runs in the folder open on
the server. Bots are refused.

Left: the same on `spacron-server` (`box_mcp.rs`, `box_agents.rs`) for server to
server, choosing the folder by matching Git remote URL, and passing a stop on.

Done when: an agent on A gets its result from B across a dropped connection.

## Moving a chat to a server and back (built)

Right-click a chat: "Move to a server", or "Move back to this computer".
`src/lib/services/move-chat-machine.ts` drives it; `src-tauri/src/project_sync.rs`
moves the project.

- The project travels as a git bundle plus one snapshot commit of the uncommitted
  work. Later moves send only what is new. A project that is not in git is refused.
- Not sent: files git ignores (`.env`, `node_modules`), LFS objects, submodule
  contents and other branches.
- If the copy at the other end has changes of its own, nothing there is
  overwritten: the incoming work goes to a `spacron/from-<name>` branch and the
  chat stays where it is.
- The agent at the other end is a new one that gets the conversation so far. It
  uses that machine's own sign-in, so it must be installed and signed in there.
- The server holds that conversation and hands it over with the first message, so
  the first message can come from a phone with this computer off.

## 5. Map

A second view of the Environments list: machines as cards, routes and links as
lines, drag from one to another to link. SVG and HTML, layout as a pure tested
function. The list stays, for keyboards and screen readers.
