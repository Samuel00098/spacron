# Structured chat: attachments and inline visuals

Two things a structured chat (no PTY) has to arrange itself, because the
terminal launcher used to do them.

**Attachments cross the boundary as paths.** The composer keeps an
`attachment.path` (a picked file, or the scratch copy `save_pasted_image`
wrote) and every provider's `send(sessionId, text, images)` gets those paths —
not bytes. Each adapter then reads the file the way its wire format needs:
Codex sends `localImage` with the path; Claude and the ACP agents call
`chat_image_preview` (image-only, 15 MB cap) to get a data URL and inline the
base64 (`image` content block for ACP, `{type:'image', source:{…}}` for
Claude). Do not "fix" one of these to send data URLs from the view: Codex
would then have a data URL where it needs a path. The one parser both
inline paths share is `structured-chat/attachments.ts`.

A provider item's `images` still holds data URLs, so the transcript thumbnail
and the bytes the model saw are the same image; the journal drops them
(`journalItem`) and keeps a count in the text instead. Pasted images sit in a
temp folder emptied on exit, so `session-store.ts` also saves each sent image in
the chat's visuals folder (`chat_image_save`) and journals the file names as
`savedImages`; showing the history loads them back. Messages sent before
2026-12-26 have none: their images cannot be recovered.

**Visuals need a folder, not a PTY.** Visuals live permanently under
`<local-app-data>/spacron/chat-visuals/<key>` (`commands/chat_visuals.rs`),
not temp. Each `StructuredSessionRecord` (and `PersistedTerminalPane`) saves
its `visualsKey`, so reopening, resuming, switching agents, restarting, or
loading from the phone finds the same pages. `structured-chat/visuals.ts`
binds that key to the pane, hydrates it into the reactive
`$lib/stores/sessionVisuals.ts` store (re-exported by `terminal.ts`, shared
with CLI panes — don't create a second map), and passes
`SPACRON_CHAT_VISUALS_DIR` at launch (ACP, Codex, Claude, Pi). Forking copies
the parent's `.html` files and saved images into a new key (`chat_visuals_copy`); deleting,
pruning, evicting, or `/clear`ing a chat removes its folder
(`chat_visuals_delete`) and its saved control state. A reply's
`::spacron-visual{…}` then renders with `ChatVisual`; without a spot it says
the visual cannot be shown rather than rendering a broken frame.
