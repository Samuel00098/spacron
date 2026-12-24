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

## 3. Links

- `link_offer` on the target mints a one-use code (5 minutes). The app passes it
  to the source with the target's address and expected machine id.
- The source checks the id, refuses itself and targets that are too old, and
  swaps the code for its **own** token. The target's main token is never shared:
  it unlocks a shell.
- Target stores a hash of the token, the source's id, the access level and last
  use. Source stores the token in a file readable only by its user.
- One-way, never chained, ends after 30 days unused, revocable on both sides.
- Access: read-only, ask first, full. Enforced by the **target**.
- Plain `ws://` only over loopback or Tailscale; otherwise `wss://`.

Done when: a revoked, expired, reused or wrong-machine code or token is refused
in tests against two real servers.

## 4. `delegate_task` to a linked machine

Add an optional `machine` to the server's own `delegate_task` and `list_agents`
(`box_mcp.rs`, `box_agents.rs`). The target picks the folder by matching Git
remote URL and asks for one when there is no single match. The source follows the
task until it ends, retries while the target is asleep, and passes a stop on.

Done when: an agent on A gets its result from B across a dropped connection.

## 5. Map

A second view of the Environments list: machines as cards, routes and links as
lines, drag from one to another to link. SVG and HTML, layout as a pure tested
function. The list stays, for keyboards and screen readers.

## Decisions for you before step 3

1. **Does this PC take part?** The desktop app has no server to link *to*, so at
   first only servers can be targets. Making this PC one means running
   `spacron-server` on it in the background.
2. **Default access for a new link.** Suggested: ask first.
