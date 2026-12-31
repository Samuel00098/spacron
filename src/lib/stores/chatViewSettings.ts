import { writable, type Writable } from '$lib/stores/storeCompat';

/**
 * Settings > Chat: how an agent terminal's chat view (`TerminalChatView`)
 * looks and behaves. Modelled on Orca's chat settings (appearance + behaviour);
 * only settings the view actually honours live here.
 */

/** `app`, `system` and `terminal` follow those fonts; anything else names an installed font family. */
export type ChatFontChoice = 'app' | 'system' | 'terminal' | (string & {});
export type ChatWidthChoice = 'narrow' | 'wide' | 'full';

/** A font family name safe to put in CSS, or null. */
export function cleanFontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.replace(/["'`;{}<>\\]/g, '').trim();
  return name.length > 0 && name.length <= 120 ? name : null;
}
export interface ChatAppearance {
  font: ChatFontChoice;
  /** px, or null to follow the app's UI font size. */
  fontSize: number | null;
  /** px, for code blocks, inline code, commands and tool output. */
  codeFontSize: number;
  /** Use the terminal's font and colours for the whole chat. */
  matchTerminal: boolean;
  /** How bright text is against the background: 100 is the theme as is. */
  contrast: number;
  /** Column width for messages and composer: narrow (760px), wide (1040px), or full (100%). */
  width: ChatWidthChoice;
}

export const CHAT_FONT_SIZE_RANGE = { min: 11, max: 20 } as const;
export const CHAT_CODE_FONT_SIZE_RANGE = { min: 10, max: 18 } as const;
export const CHAT_CONTRAST_RANGE = { min: 70, max: 130 } as const;
export const DEFAULT_CHAT_APPEARANCE: ChatAppearance = {
  font: 'app',
  fontSize: null,
  codeFontSize: 12,
  matchTerminal: false,
  contrast: 100,
  width: 'narrow',
};

function clampInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : null;
}

/** Saved settings are untrusted (hand-edited, older versions): keep what is valid. */
export function normalizeChatAppearance(value: unknown): ChatAppearance {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    font: cleanFontFamily(v.font) ?? 'app',
    fontSize: clampInt(v.fontSize, CHAT_FONT_SIZE_RANGE.min, CHAT_FONT_SIZE_RANGE.max),
    codeFontSize:
      clampInt(v.codeFontSize, CHAT_CODE_FONT_SIZE_RANGE.min, CHAT_CODE_FONT_SIZE_RANGE.max)
      ?? DEFAULT_CHAT_APPEARANCE.codeFontSize,
    matchTerminal: v.matchTerminal === true,
    contrast: clampInt(v.contrast, CHAT_CONTRAST_RANGE.min, CHAT_CONTRAST_RANGE.max) ?? DEFAULT_CHAT_APPEARANCE.contrast,
    width: v.width === 'wide' || v.width === 'full' ? v.width : 'narrow',
  };
}

export function persisted<T>(key: string, fallback: T, normalize: (raw: unknown) => T): Writable<T> {
  let initial = fallback;
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
    if (raw != null) initial = normalize(JSON.parse(raw));
  } catch {
    // Unreadable or restricted storage: defaults.
  }
  const store = writable<T>(initial);
  store.subscribe((value) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Restricted storage: the choice lasts for this session only.
    }
  });
  return store;
}

export const bool = (fallback: boolean) => (raw: unknown) => (typeof raw === 'boolean' ? raw : fallback);

/** `own`, with every value still at its default taken from `chat`. */
export function followChatAppearance<T extends typeof DEFAULT_CHAT_APPEARANCE>(own: T, chat: typeof DEFAULT_CHAT_APPEARANCE): T {
  const result = { ...own };
  for (const key of Object.keys(DEFAULT_CHAT_APPEARANCE) as (keyof typeof DEFAULT_CHAT_APPEARANCE)[]) {
    if (own[key] === DEFAULT_CHAT_APPEARANCE[key]) (result as Record<string, unknown>)[key] = chat[key];
  }
  return result;
}

export const chatAppearance = persisted('spacron_chat_appearance', DEFAULT_CHAT_APPEARANCE, normalizeChatAppearance);

/** Sending while scrolled up jumps to the latest message and follows the reply. */
export const chatScrollToLatestOnSend = persisted('spacron_chat_scroll_on_send', true, bool(true));

/** Browser spellcheck and autocorrect in the chat's message box. */
export const chatComposerSpellcheck = persisted('spacron_chat_spellcheck', true, bool(true));

/**
 * Whether newly launched agents get a folder for inline visuals
 * (`SPACRON_CHAT_VISUALS_DIR`). Applies to agents started after the change.
 */
export const chatInlineVisuals = persisted('spacron_chat_inline_visuals', true, bool(true));

export type ChatSnapshotTarget = 'window' | 'area' | 'screen';

export interface ChatSnapshotSettings {
  /** Global shortcut enabled to capture any desktop window straight into the active chat. */
  enabled: boolean;
  /** Electron accelerator string (e.g. "Alt+Shift+P", "CommandOrControl+Shift+9", "F8"). */
  shortcut: string;
  /** What the shortcut captures: the window in front, a box you drag, or the whole screen. */
  target: ChatSnapshotTarget;
  /** Open the picture to draw on before it goes to the chat. */
  draw: boolean;
  /** Also read the target window's accessibility tree / visible UI text when supported. */
  includeAppText: boolean;
  /** Play a subtle shutter sound when a SnapShot is captured. */
  sound: boolean;
  /** Briefly flash the window edge when a SnapShot lands. */
  flash: boolean;
}

export const CHAT_SNAPSHOT_SHORTCUT_PRESETS = [
  'Alt+Shift+P',
  'CommandOrControl+Shift+9',
  'CommandOrControl+Shift+8',
  'F8',
] as const;

export const DEFAULT_CHAT_SNAPSHOT_SETTINGS: ChatSnapshotSettings = {
  enabled: false,
  shortcut: 'Alt+Shift+P',
  target: 'window',
  draw: true,
  includeAppText: true,
  sound: true,
  flash: true,
};

export function normalizeChatSnapshotSettings(raw: unknown): ChatSnapshotSettings {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const shortcut = typeof v.shortcut === 'string' && v.shortcut.trim().length > 0 && v.shortcut.trim().length <= 64
    ? v.shortcut.trim()
    : DEFAULT_CHAT_SNAPSHOT_SETTINGS.shortcut;
  return {
    enabled: v.enabled === true,
    shortcut,
    target: v.target === 'area' || v.target === 'screen' ? v.target : DEFAULT_CHAT_SNAPSHOT_SETTINGS.target,
    draw: typeof v.draw === 'boolean' ? v.draw : DEFAULT_CHAT_SNAPSHOT_SETTINGS.draw,
    includeAppText: typeof v.includeAppText === 'boolean' ? v.includeAppText : DEFAULT_CHAT_SNAPSHOT_SETTINGS.includeAppText,
    sound: typeof v.sound === 'boolean' ? v.sound : DEFAULT_CHAT_SNAPSHOT_SETTINGS.sound,
    flash: typeof v.flash === 'boolean' ? v.flash : DEFAULT_CHAT_SNAPSHOT_SETTINGS.flash,
  };
}

export const chatSnapshotSettings = persisted<ChatSnapshotSettings>(
  'spacron_chat_snapshots',
  DEFAULT_CHAT_SNAPSHOT_SETTINGS,
  normalizeChatSnapshotSettings,
);

/**
 * Messages sent while the agent is working wait in the chat as cards you can
 * edit, reorder or delete, and go in one at a time as each turn ends. Off
 * types them straight into the CLI, which queues or steers them itself.
 */
export const chatQueueFollowUps = persisted('spacron_chat_queue_follow_ups', true, bool(true));

/** A "New" line above messages that arrived while you were scrolled up or away. */
export const chatMarkNewMessages = persisted('spacron_chat_mark_new', true, bool(true));

/**
 * Name a new chat from its first message, so /history and the tab strip show
 * something recognisable. Off leaves the agent's own name until you rename it.
 */
export const chatAutoNames = persisted('spacron_chat_auto_names', true, bool(true));

/** The time beside each message. */
export const chatShowTimestamps = persisted('spacron_chat_timestamps', false, bool(false));

/** Under a project chat's composer: worktree or main checkout, and its branch. */
export const chatShowWorkspace = persisted('spacron_chat_show_workspace', false, bool(false));

/** Hovering a web link in a reply shows a preview card (fetched from the linked site). */
export const chatLinkPreviews = persisted('spacron_chat_link_previews', true, bool(true));

/** Diff cards on edits, and the list of files each turn changed. */
export const chatTurnDiffs = persisted('spacron_chat_turn_diffs', true, bool(true));

export type ChatToolCallsVisibility = 'all' | 'hide-successful';

/**
 * Whether completed tool calls stay in the conversation or collapse away once
 * they succeed (keeping running and failed calls visible).
 */
export const chatToolCallsVisibility = persisted<ChatToolCallsVisibility>(
  'spacron_chat_tool_calls_visibility',
  'all',
  (raw) => (raw === 'hide-successful' ? 'hide-successful' : 'all'),
);

/** Cards for pull requests a turn opened, with their CI checks (through `gh`). */
export const chatPullRequests = persisted('spacron_chat_pull_requests', true, bool(true));

/** When a usage limit stops the agent, send "continue" once the limit resets. */
export const chatUsageAutoContinue = persisted('spacron_chat_usage_auto_continue', false, bool(false));

/** When a usage limit stops the agent, move the chat to another saved account with usage left. */
export const chatUsageAutoSwitchAccount = persisted('spacron_chat_usage_switch_account', false, bool(false));

/** Starter prompts in an empty chat. */
export const chatSuggestedPrompts = persisted('spacron_chat_suggested_prompts', true, bool(true));

/** A line in the chat when CI finishes on a pull request the agent opened. */
export const chatCiLines = persisted('spacron_chat_ci_lines', true, bool(true));

/**
 * Let a model rewrite the first-message name into a short title. It makes one
 * small request to the configured AI provider per new chat, which spends that
 * provider's credits, so it is only ever opt-in. It applies to project chats;
 * standalone chats are titled by their own agent.
 */
export const chatModelNames = persisted('spacron_chat_model_names', false, bool(false));

export interface ChatSnoozeTimes {
  /** `HH:MM`, for Tomorrow and Next week. */
  morning: string;
  /** `HH:MM`, for This evening. */
  evening: string;
  /** Day Next week lands on, 0 = Sunday. */
  weekday: number;
  /** Custom relative snooze presets in minutes (e.g. 60 = "In 1 hour", 180 = "In 3 hours"). */
  quickMinutes?: number[];
}

export const DEFAULT_CHAT_SNOOZE_QUICK_MINUTES = [60, 180] as const;
export const CHAT_SNOOZE_QUICK_MIN_MINUTES = 1;
export const CHAT_SNOOZE_QUICK_MAX_MINUTES = 30 * 24 * 60;
export const CHAT_SNOOZE_QUICK_MAX_ITEMS = 8;

export const DEFAULT_CHAT_SNOOZE_TIMES: ChatSnoozeTimes = {
  morning: '09:00',
  evening: '18:00',
  weekday: 1,
  quickMinutes: [...DEFAULT_CHAT_SNOOZE_QUICK_MINUTES],
};

export function normalizeChatSnoozeQuickMinutes(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_CHAT_SNOOZE_QUICK_MINUTES];
  const unique = new Set<number>();
  for (const item of raw) {
    const minutes = clampInt(item, CHAT_SNOOZE_QUICK_MIN_MINUTES, CHAT_SNOOZE_QUICK_MAX_MINUTES);
    if (minutes !== null) unique.add(minutes);
  }
  return [...unique].sort((a, b) => a - b).slice(0, CHAT_SNOOZE_QUICK_MAX_ITEMS);
}

export function formatSnoozeQuickMinutes(minutes: number): { id: string; chip: string; label: string } {
  const clean = clampInt(minutes, CHAT_SNOOZE_QUICK_MIN_MINUTES, CHAT_SNOOZE_QUICK_MAX_MINUTES) ?? 60;
  if (clean % (24 * 60) === 0) {
    const days = clean / (24 * 60);
    return { id: `${days}d`, chip: `${days}d`, label: days === 1 ? 'In 1 day' : `In ${days} days` };
  }
  if (clean % 60 === 0) {
    const hours = clean / 60;
    return { id: `${hours}h`, chip: `${hours}h`, label: hours === 1 ? 'In 1 hour' : `In ${hours} hours` };
  }
  return { id: `${clean}m`, chip: `${clean}m`, label: clean === 1 ? 'In 1 minute' : `In ${clean} minutes` };
}

const clockTime = (value: unknown, fallback: string) =>
  typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;

/** The times offered by the clock menu on a chat row. */
export const chatSnoozeTimes = persisted<ChatSnoozeTimes>('spacron_chat_snooze_times', DEFAULT_CHAT_SNOOZE_TIMES, (raw) => {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    morning: clockTime(v.morning, DEFAULT_CHAT_SNOOZE_TIMES.morning),
    evening: clockTime(v.evening, DEFAULT_CHAT_SNOOZE_TIMES.evening),
    weekday: clampInt(v.weekday, 0, 6) ?? DEFAULT_CHAT_SNOOZE_TIMES.weekday,
    quickMinutes: normalizeChatSnoozeQuickMinutes(v.quickMinutes),
  };
});

/** Days of no activity before a chat is deleted for good; 0 keeps chats forever. */
export const CHAT_RETENTION_CHOICES = [10, 30, 60, 90, 0] as const;
// The previous store wrote 30 even when nobody chose it. Migrate that ambiguous
// value to Never once. A subsequent explicit choice of 30 must survive restart.
function initialProjectRetention(): number {
  try {
    const old = window.localStorage.getItem('spacron_chat_retention_days');
    return old === '10' || old === '60' || old === '90' ? Number(old) : 0;
  } catch {
    return 0;
  }
}

export const chatRetentionDays = persisted('spacron_chat_retention_days_v2', initialProjectRetention(), (raw) =>
  typeof raw === 'number' && (CHAT_RETENTION_CHOICES as readonly number[]).includes(raw) ? raw : 0);

export const SETTLED_PAGE_SIZES = [10, 25, 50] as const;
export const settledPageSize = persisted<number>('spacron_settled_page_size', 10, (raw) =>
  typeof raw === 'number' && SETTLED_PAGE_SIZES.some((size) => size === raw) ? raw : 10);

export const standaloneChatRetentionDays = persisted('spacron_standalone_chat_retention_days', 0, (raw) =>
  typeof raw === 'number' && (CHAT_RETENTION_CHOICES as readonly number[]).includes(raw) ? raw : 0);

function initialNoProjectDefaultAccess(): 'ask' | 'auto' | 'full-access' {
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem('spacron_no_project_chat_default_access') == null) {
      const legacy = window.localStorage.getItem('spacron_standalone_chat_default_access');
      if (legacy != null && JSON.parse(legacy) === 'auto') return 'auto';
    }
  } catch {
    // Restricted storage: fall back to full access.
  }
  return 'full-access';
}

export const standaloneChatDefaultAccess = persisted<'ask' | 'auto' | 'full-access'>(
  'spacron_no_project_chat_default_access', initialNoProjectDefaultAccess(),
  (raw) => raw === 'ask' || raw === 'auto' || raw === 'full-access' ? raw : 'full-access',
);

export type AutoSettleUnit = 'minutes' | 'hours' | 'days';

export const AUTO_SETTLE_UNIT_MS: Record<AutoSettleUnit, number> = {
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

export const AUTO_SETTLE_UNIT_MAX: Record<AutoSettleUnit, number> = {
  minutes: 365 * 24 * 60,
  hours: 365 * 24,
  days: 365,
};

/** Idle time before a quiet thread auto-settles: 1 minute to 365 days (default 7 days). */
export const CHAT_AUTO_SETTLE_MIN_MS = AUTO_SETTLE_UNIT_MS.minutes;
export const CHAT_AUTO_SETTLE_MAX_MS = 365 * AUTO_SETTLE_UNIT_MS.days;
export const DEFAULT_CHAT_AUTO_SETTLE_MS = 7 * AUTO_SETTLE_UNIT_MS.days;

export function normalizeChatAutoSettleMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CHAT_AUTO_SETTLE_MS;
  const rounded = Math.round(raw / CHAT_AUTO_SETTLE_MIN_MS) * CHAT_AUTO_SETTLE_MIN_MS;
  return Math.min(CHAT_AUTO_SETTLE_MAX_MS, Math.max(CHAT_AUTO_SETTLE_MIN_MS, rounded));
}

export function splitAutoSettleDuration(ms: number): { amount: number; unit: AutoSettleUnit } {
  const clean = normalizeChatAutoSettleMs(ms);
  if (clean % AUTO_SETTLE_UNIT_MS.days === 0) return { amount: clean / AUTO_SETTLE_UNIT_MS.days, unit: 'days' };
  if (clean % AUTO_SETTLE_UNIT_MS.hours === 0) return { amount: clean / AUTO_SETTLE_UNIT_MS.hours, unit: 'hours' };
  return { amount: Math.max(1, Math.round(clean / AUTO_SETTLE_UNIT_MS.minutes)), unit: 'minutes' };
}

export function formatAutoSettleDuration(ms: number): string {
  const { amount, unit } = splitAutoSettleDuration(ms);
  const label = amount === 1 ? unit.slice(0, -1) : unit;
  return `${amount} ${label}`;
}

/** Whether idle threads automatically move into Settled. */
export const chatAutoSettleEnabled = persisted('spacron_chat_auto_settle_enabled', true, bool(true));

/** Idle time (ms) before a thread automatically moves into Settled. */
export const chatAutoSettleMs = persisted(
  'spacron_chat_auto_settle_ms',
  DEFAULT_CHAT_AUTO_SETTLE_MS,
  normalizeChatAutoSettleMs,
);
