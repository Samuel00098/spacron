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

## 3. Links (built: this PC to a server, and server to server)

Set per server in Settings > Connections. Not built: linking a server to this PC
(the desktop app has no server to link to; that would mean running
`spacron-server` on it in the background).

- `link_offer` on the target (`src-tauri/src/remote/links.rs`) mints a one-use
  code (5 minutes). The PC (`src-tauri/src/commands/remote_link.rs`) swaps it on
  `/link` for its **own** token. The target's main token is never given to
  agents: it unlocks a shell.
- Target stores a hash of the token, the source's id and the access level. The PC
  keeps the token in the system keychain; no command returns it to the UI.
- One-way, never chained, ends after 30 days unused, revocable by the source and
  with the target's main token. Each server in Settings lists the servers whose
  agents can use it.
- Server A to server B (`src-tauri/src/remote/box_links.rs`): the desktop app gets
  the one-use code from B and hands it to A, which swaps it itself. A keeps its
  token in an owner-only file, `link-keys.json`; neither main token is passed on.
  Any process of the same user on A can read that file.
- B must be saved with an address A can reach, so not a loopback or tunnel one.
- Access: ask first (suggested), read-only, full. Enforced by the **target**: in
  ask mode it holds the request until the user allows it, once, within 30
  minutes. For server to server the question appears in the desktop app, so with
  the app closed only a link that does not ask can start work. The answer comes over the same link, so ask mode guards against
  agents, not against someone who has stolen the PC's link token.
- Plain `ws://` only over loopback or Tailscale; otherwise `wss://`.
- A server must run this version before it can be linked.

## 4. `delegate_task` to a linked machine (built)

Agents on this PC or on a linked server pass `machine` to `list_agents`,
`read_agent_output`, `delegate_task`, `bounce_task`, `check_task` and `stop_task`.
Bots are refused, and so are agents that are themselves working for another
machine, so work is never passed on a second time.

- Folder: the one named in `folder`, else the project on the target with the same
  Git remote URL (`link_folders.rs`), else the folder open there.
- The target keeps the outcome, so a dropped connection loses nothing: the caller
  connects again and asks with the same handle.
- Tasks do not survive a restart of the target.

## Moving a chat to a server and back (built)

Right-click a chat: "Move to a server", or "Move back to this computer".
`src/lib/services/move-chat-machine.ts` drives it; `src-tauri/src/project_sync.rs`
moves the project.

- The project travels as a git bundle plus one snapshot commit of the uncommitted
  work. Later moves send only what is new. A project that is not in git is refused.
- Not sent: files git ignores (`node_modules`), LFS objects, submodule contents
  and other branches. `.env` files are the exception: the first time a project
  goes to a server, Spacron names the ones missing there and asks. It never
  replaces one that is already on the server.
- If the copy at the other end has changes of its own, nothing there is
  overwritten: the incoming work goes to a `spacron/from-<name>` branch and the
  chat stays where it is.
- The agent at the other end is a new one that gets the conversation so far. It
  uses that machine's own sign-in, so it must be installed and signed in there.
- The server holds that conversation and hands it over with the first message, so
  the first message can come from a phone with this computer off.

## Opening a project on a server (built)

A project's menu in the project list has "Open on <server>" for each saved
server (`src/lib/services/open-on-server.ts`). It looks for the copy Spacron sent
before, then for a project there with the same Git address. With no copy it offers
to send one. When this computer has work the server lacks it offers to send that;
when both sides changed it says so and merges nothing.

Projects opened on a server stay in the list under "On servers"
(`src/lib/stores/serverProjects.ts`), so one click connects and opens them.

A phone that was given control can answer another server's request while this
computer is off (`links.requests`, `links.answer`; `mobile/src/LinkRequests.tsx`).

## 5. Map (built)

"Show map" above the Environments list (`src/lib/components/shared/LinkMap.tsx`):
machines as cards, this computer's connections as dashed lines, links as arrows.
Dragging one machine to another, or clicking an arrow, opens the same control the
list has; nothing changes until an access level is picked. The layout is a pure
tested function (`src/lib/services/link-map.ts`). The list stays, for keyboards
and screen readers.
