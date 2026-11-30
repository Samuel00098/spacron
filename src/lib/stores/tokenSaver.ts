import { bool, persisted } from '$lib/stores/chatViewSettings';

/**
 * Settings > Agents > Token saver: cut what Spacron itself adds to an agent's
 * context, so a subscription's allowance goes further. It shortens the standing
 * brief, asks agents to work frugally and drops the follow-up suggestion
 * request. It never removes tools or changes the model or reasoning effort.
 */
export const tokenSaver = persisted<boolean>('spacron_token_saver_v1', false, bool(false));

/**
 * The working habits asked of an agent while Token saver is on. Plain ASCII on
 * one line: it is also pasted into REPLs (see agent-charter.ts).
 */
export const TOKEN_SAVER_RULE =
  'Search before opening files and read only the parts you need; do not re-read what is already in context. Keep command output short (quiet flags, filters, last lines). Run the narrowest test that proves the change. Load only the tools and skills the task needs. Keep replies brief and do not repeat code or logs back.';
