/**
 * Settings > Chat: everything about the chat view of an agent terminal
 * (`TerminalChatView`), laid out the way Orca lays out its chat settings:
 * opening and per-agent launch mode, appearance, turn activity, behaviour.
 *
 * Every control here is honoured by the view. Orca settings that only make
 * sense for its own app-hosted chat sessions (stop idle agents, resume after
 * restart, shell environment, naming agents) are left out on purpose: a chat
 * here is a view of a live terminal, which already does those things itself.
 */

import { deletePrompt, savedPrompts, savePrompt, updatePrompt } from '$lib/stores/savedPrompts';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { subagentOpenIn } from '$lib/services/structured-chat/subagent-pane-policy';
import { useStore } from '$lib/react/useStore';
import Dropdown from '$lib/components/shared/Dropdown.tsx';
import {
  AUTO_SETTLE_UNIT_MAX,
  AUTO_SETTLE_UNIT_MS,
  CHAT_CODE_FONT_SIZE_RANGE,
  CHAT_CONTRAST_RANGE,
  CHAT_FONT_SIZE_RANGE,
  CHAT_SNAPSHOT_SHORTCUT_PRESETS,
  type ChatSnapshotTarget,
  CHAT_SNOOZE_QUICK_MAX_ITEMS,
  CHAT_SNOOZE_QUICK_MAX_MINUTES,
  DEFAULT_CHAT_APPEARANCE,
  DEFAULT_CHAT_SNOOZE_QUICK_MINUTES,
  chatAppearance,
  chatAutoNames,
  chatAutoSettleEnabled,
  chatAutoSettleMs,
  chatModelNames,
  chatCiLines,
  chatComposerSpellcheck,
  chatInlineVisuals,
  chatLinkPreviews,
  chatMarkNewMessages,
  chatPullRequests,
  chatQueueFollowUps,
  chatRetentionDays,
  SETTLED_PAGE_SIZES,
  settledPageSize,
  chatScrollToLatestOnSend,
  chatShowTimestamps,
  chatShowWorkspace,
  chatSnapshotSettings,
  chatSuggestedPrompts,
  chatToolCallsVisibility,
  chatTurnDiffs,
  chatUsageAutoContinue,
  CHAT_RETENTION_CHOICES,
  chatSnoozeTimes,
  formatAutoSettleDuration,
  formatSnoozeQuickMinutes,
  normalizeChatAutoSettleMs,
  normalizeChatSnoozeQuickMinutes,
  splitAutoSettleDuration,
  standaloneChatDefaultAccess,
  standaloneChatRetentionDays,
  type AutoSettleUnit,
  type ChatAppearance,
  type ChatFontChoice,
  type ChatToolCallsVisibility,
  type ChatWidthChoice,
} from '$lib/stores/chatViewSettings';
import {
  agentCmdOverrides,
  agentDefaultArgs,
  agentDefaultEnv,
  agentPermissionMode,
  canonicalShortcutString,
  chatAutoAnswerInline,
  chatFollowUpSuggestions,
  chatDefaultAccessMode,
  userShortcuts,
} from '$lib/stores/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import type { ChatAccessMode } from '$lib/types/chat';
import { effectiveAgentMode } from '$lib/services/agent-permissions';
import { getAgentRoster } from '$lib/stores/runs';
import { customAgents, removedPresetAgents } from '$lib/stores/customAgents';
import { acpCommandOverrides, acpDisabledCommands, acpExplicitCommands, acpRegistryEnabled, detectedCliPermissions, discoveredAcpCommands } from '$lib/stores/acpRegistry';
import { PANEL_POLL_INTERVAL_MS, refreshUsage, usageState } from '$lib/stores/usage';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import { structuredAccessFor } from '$lib/services/structured-chat/defaults';
import { structuredSessions, updateStandaloneStructuredRecord } from '$lib/services/structured-chat/session-store';
import { snoozeWakeLabel } from '$lib/components/workspace/chatRecency';
import {
  captureDesktopSnapshot,
  formatAcceleratorFromKeyboardEvent,
  snapshotCapturing,
  snapshotRegistrationError,
} from '$lib/services/snapshots';
import { tokenSaver } from '$lib/stores/tokenSaver';
import './ChatSettingsPane.css';

function searchKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

function Card({ title, subtitle, children }: { title?: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="settings-card chat-settings-card" data-settings-section={title ? searchKey(title) : undefined}>
      {title && <h3>{title}</h3>}
      {subtitle && <p className="chat-settings-subtitle">{subtitle}</p>}
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

/** `userOnly`: computer use may not change it (docs/computer-use.md). */
function Row({ title, detail, userOnly, children }: { title: string; detail?: React.ReactNode; userOnly?: boolean; children?: React.ReactNode }) {
  return (
    <div className={`settings-control-row${userOnly ? ' user-only' : ''}`} {...(userOnly ? { role: 'group', 'aria-label': title } : {})} data-settings-key={searchKey(title)}>
      <div className="settings-control-copy">
        <span>{title}</span>
        {detail && <small>{detail}</small>}
      </div>
      {children && <div className="settings-control">{children}</div>}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      className={`settings-toggle${checked ? ' active' : ''}`}
      onClick={() => onChange(!checked)}
      aria-label={label}
      aria-pressed={checked}
    >
      <span />
    </button>
  );
}

/** A row of choices with one picked, like Orca's Chat | CLI and width switches. */
function Segmented<T extends string>({ value, options, onChange, label, size = 'md' }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={`chat-settings-seg ${size}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? 'active' : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DURATION_UNIT_OPTIONS: { value: AutoSettleUnit; label: string }[] = [
  { value: 'minutes', label: 'Minutes' },
  { value: 'hours', label: 'Hours' },
  { value: 'days', label: 'Days' },
];

const SNOOZE_UNIT_MINUTES: Record<AutoSettleUnit, number> = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
};

const SNOOZE_UNIT_MAX: Record<AutoSettleUnit, number> = {
  minutes: CHAT_SNOOZE_QUICK_MAX_MINUTES,
  hours: Math.floor(CHAT_SNOOZE_QUICK_MAX_MINUTES / 60),
  days: Math.floor(CHAT_SNOOZE_QUICK_MAX_MINUTES / (24 * 60)),
};

/** Times for the clock menu on a chat row, and the chats waiting to come back. */
function SchedulingCard() {
  const times = useStore(chatSnoozeTimes);
  const sessions = useStore(structuredSessions);
  const [now, setNow] = useState(Date.now);
  const [quickAmount, setQuickAmount] = useState('30');
  const [quickUnit, setQuickUnit] = useState<AutoSettleUnit>('minutes');
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const waiting = Object.values(sessions)
    .filter((record) => (record.snoozedUntil ?? 0) > now && !record.archived && !record.hidden)
    .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0));
  const quickMinutes = times.quickMinutes ?? [...DEFAULT_CHAT_SNOOZE_QUICK_MINUTES];
  const isDefaultQuick = quickMinutes.length === DEFAULT_CHAT_SNOOZE_QUICK_MINUTES.length
    && quickMinutes.every((value, index) => value === DEFAULT_CHAT_SNOOZE_QUICK_MINUTES[index]);
  const parsedQuickAmount = Math.round(Number(quickAmount));
  const candidateMinutes = Number.isFinite(parsedQuickAmount) && parsedQuickAmount >= 1
    ? Math.min(CHAT_SNOOZE_QUICK_MAX_MINUTES, parsedQuickAmount * SNOOZE_UNIT_MINUTES[quickUnit])
    : null;
  const canAddQuick = candidateMinutes !== null
    && quickMinutes.length < CHAT_SNOOZE_QUICK_MAX_ITEMS
    && !quickMinutes.includes(candidateMinutes);

  const setTime = (key: 'morning' | 'evening', value: string) => {
    if (value) chatSnoozeTimes.set({ ...times, [key]: value });
  };
  const setQuickPresets = (next: number[]) => {
    chatSnoozeTimes.set({ ...times, quickMinutes: normalizeChatSnoozeQuickMinutes(next) });
  };
  const addQuickPreset = () => {
    if (!canAddQuick || candidateMinutes === null) return;
    setQuickPresets([...quickMinutes, candidateMinutes]);
  };
  return (
    <Card title="Scheduling" subtitle="The clock on a chat puts it away and brings it back to your list at the time you pick. You can customize quick snooze options here or pick a custom date from the snooze menu.">
      <div className="settings-control-row chat-settings-snooze-presets" data-settings-key="custom-snooze-presets">
        <div className="settings-control-copy">
          <span>Custom snooze presets</span>
          <small>Quick durations shown in the Snooze menu on each chat.</small>
        </div>
        <div className="settings-control chat-settings-duration">
          <input
            type="number"
            min={1}
            max={SNOOZE_UNIT_MAX[quickUnit]}
            step={1}
            value={quickAmount}
            aria-label="Custom snooze duration"
            onChange={(e) => setQuickAmount(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addQuickPreset();
              }
            }}
          />
          <Dropdown
            options={DURATION_UNIT_OPTIONS}
            value={quickUnit}
            ariaLabel="Custom snooze duration unit"
            onChange={(value) => setQuickUnit(value as AutoSettleUnit)}
          />
          <button
            type="button"
            className="settings-secondary chat-settings-add-btn"
            disabled={!canAddQuick}
            onClick={addQuickPreset}
          >
            Add
          </button>
        </div>
        <div className="chat-settings-presets chat-settings-snooze-chips" role="group" aria-label="Configured snooze presets">
          {quickMinutes.map((minutes) => {
            const formatted = formatSnoozeQuickMinutes(minutes);
            return (
              <span key={minutes} className="chat-settings-snooze-chip">
                <span>{formatted.label}</span>
                <button
                  type="button"
                  aria-label={`Remove ${formatted.label}`}
                  title={`Remove ${formatted.label}`}
                  onClick={() => setQuickPresets(quickMinutes.filter((item) => item !== minutes))}
                >
                  ×
                </button>
              </span>
            );
          })}
          {!isDefaultQuick && (
            <button
              type="button"
              className="chat-settings-snooze-reset"
              onClick={() => setQuickPresets([...DEFAULT_CHAT_SNOOZE_QUICK_MINUTES])}
            >
              Reset defaults
            </button>
          )}
        </div>
      </div>
      <Row title="Morning time" detail="Used by Tomorrow and Next week.">
        <input type="time" className="settings-input" value={times.morning} aria-label="Morning time" onChange={(e) => setTime('morning', e.target.value)} />
      </Row>
      <Row title="Evening time" detail="Used by This evening.">
        <input type="time" className="settings-input" value={times.evening} aria-label="Evening time" onChange={(e) => setTime('evening', e.target.value)} />
      </Row>
      <Row title="Next week starts on" detail="The day Next week brings a chat back.">
        <Dropdown
          options={WEEKDAYS.map((label, index) => ({ value: String(index), label }))}
          value={String(times.weekday)}
          onChange={(value) => chatSnoozeTimes.set({ ...times, weekday: Number(value) })}
          ariaLabel="Next week starts on"
        />
      </Row>
      <Row title="Scheduled chats" detail={waiting.length ? `${waiting.length} waiting to come back.` : 'None right now.'} />
      {waiting.map((record) => (
        <Row key={record.id} title={record.title?.trim() || 'New chat'} detail={snoozeWakeLabel(record.snoozedUntil!, now)}>
          <button type="button" className="settings-secondary" onClick={() => updateStandaloneStructuredRecord(record.id, { snoozedUntil: null })}>
            Bring back now
          </button>
        </Row>
      ))}
    </Card>
  );
}

const AUTO_SETTLE_PRESETS: { label: string; ms: number; unit: AutoSettleUnit }[] = [
  { label: '15m', ms: 15 * AUTO_SETTLE_UNIT_MS.minutes, unit: 'minutes' },
  { label: '30m', ms: 30 * AUTO_SETTLE_UNIT_MS.minutes, unit: 'minutes' },
  { label: '1h', ms: 1 * AUTO_SETTLE_UNIT_MS.hours, unit: 'hours' },
  { label: '6h', ms: 6 * AUTO_SETTLE_UNIT_MS.hours, unit: 'hours' },
  { label: '1d', ms: 1 * AUTO_SETTLE_UNIT_MS.days, unit: 'days' },
  { label: '3d', ms: 3 * AUTO_SETTLE_UNIT_MS.days, unit: 'days' },
  { label: '7d', ms: 7 * AUTO_SETTLE_UNIT_MS.days, unit: 'days' },
];

/** Automatic settling of quiet threads after a configurable idle duration. */
function AutoSettleCard() {
  const enabled = useStore(chatAutoSettleEnabled);
  const idleMs = useStore(chatAutoSettleMs);
  const split = splitAutoSettleDuration(idleMs);
  const [unit, setUnit] = useState<AutoSettleUnit>(split.unit);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (idleMs % AUTO_SETTLE_UNIT_MS[unit] !== 0) {
      setUnit(splitAutoSettleDuration(idleMs).unit);
    }
  }, [idleMs, unit]);

  const maxAmount = AUTO_SETTLE_UNIT_MAX[unit];
  const amount = Math.min(maxAmount, Math.max(1, Math.round(idleMs / AUTO_SETTLE_UNIT_MS[unit])));

  const saveAmount = (nextAmount: number, nextUnit: AutoSettleUnit = unit) => {
    const clamped = Math.min(AUTO_SETTLE_UNIT_MAX[nextUnit], Math.max(1, Math.round(nextAmount)));
    chatAutoSettleMs.set(normalizeChatAutoSettleMs(clamped * AUTO_SETTLE_UNIT_MS[nextUnit]));
  };

  const commit = () => {
    if (text == null) return;
    const n = Math.round(Number(text));
    if (Number.isFinite(n) && n >= 1) saveAmount(n);
    setText(null);
  };

  return (
    <Card
      title="Auto-settle"
      subtitle="Move idle threads into Settled automatically after the time you pick. Pinned, running, and open threads stay active."
    >
      <Row
        title="Auto-settle idle threads"
        detail={
          enabled
            ? `Idle threads move to Settled after ${formatAutoSettleDuration(idleMs)}.`
            : 'Threads stay in your active list until you settle them yourself.'
        }
      >
        <Toggle
          label="Toggle auto-settle idle threads"
          checked={enabled}
          onChange={chatAutoSettleEnabled.set}
        />
      </Row>
      <div
        className={`settings-control-row chat-settings-autosettle${enabled ? '' : ' is-disabled'}`}
        data-settings-key="settle-after"
      >
        <div className="settings-control-copy">
          <span>Settle after</span>
          <small>Pick a preset or enter any custom duration.</small>
        </div>
        <div className="settings-control chat-settings-duration">
          <input
            type="number"
            min={1}
            max={maxAmount}
            step={1}
            disabled={!enabled}
            value={text ?? String(amount)}
            aria-label="Auto-settle custom duration"
            onChange={(e) => {
              const raw = e.target.value;
              setText(raw);
              const parsed = Math.round(Number(raw));
              if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 1) {
                saveAmount(parsed);
              }
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                saveAmount(amount + (e.key === 'ArrowUp' ? 1 : -1));
                setText(null);
              }
            }}
          />
          <Dropdown
            options={DURATION_UNIT_OPTIONS}
            value={unit}
            disabled={!enabled}
            ariaLabel="Auto-settle duration unit"
            onChange={(next) => {
              const nextUnit = next as AutoSettleUnit;
              setUnit(nextUnit);
              setText(null);
              saveAmount(amount, nextUnit);
            }}
          />
        </div>
        <div className="chat-settings-presets" role="group" aria-label="Auto-settle presets">
          {AUTO_SETTLE_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={!enabled}
              aria-pressed={enabled && idleMs === preset.ms}
              className={idleMs === preset.ms ? 'active' : undefined}
              onClick={() => {
                setUnit(preset.unit);
                setText(null);
                chatAutoSettleMs.set(preset.ms);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

/** A px field that commits on blur or Enter and keeps the value in range. */
function PxInput({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (value: number) => void; label: string }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text == null) return;
    const n = Math.round(Number(text));
    if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
    setText(null);
  };
  return (
    <span className="chat-settings-px">
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        value={text ?? String(value)}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(Math.min(max, Math.max(min, value + (e.key === 'ArrowUp' ? 1 : -1))));
            setText(null);
          }
        }}
      />
      <span>px</span>
    </span>
  );
}

const FONT_STACKS: Record<'app' | 'system' | 'terminal', string> = {
  app: 'var(--font-sans)',
  system: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  terminal: 'var(--terminal-font-family, ui-monospace, monospace)',
};

function fontStack(font: ChatFontChoice): string {
  if (font === 'app' || font === 'system' || font === 'terminal') return FONT_STACKS[font as 'app' | 'system' | 'terminal'];
  return `"${font}", system-ui, sans-serif`;
}

/** Installed font families, read once per app run (`system_font_families`). */
let installedFonts: Promise<string[]> | null = null;

function useInstalledFonts(): string[] | null {
  const [fonts, setFonts] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    installedFonts ??= invoke<string[]>('system_font_families').catch(() => []);
    void installedFonts.then((list) => { if (!cancelled) setFonts(list); });
    return () => { cancelled = true; };
  }, []);
  return fonts;
}

function appFontSize(): number {
  if (typeof document === 'undefined') return 14;
  return Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-font-size')) || 14);
}

/** Names as Orca lists them, for presets whose display name is just the command. */
const CHAT_AGENT_NAMES: Record<string, string> = {
  copilot: 'GitHub Copilot',
  omp: 'OMP',
  openclaude: 'OpenClaude',
  'cursor-agent': 'Cursor',
  agy: 'Antigravity',
};

const MODE_LABEL = { yolo: 'Full access', manual: 'Asks for approval', custom: 'Custom' } as const;

/**
 * The appearance controls, shared by Settings > Chat (agent chats) and
 * Settings > Bots (bot chats): each passes its own value and where to save it.
 */
export function ChatAppearanceRows({ appearance, onChange, showMatchTerminal = true }: {
  appearance: ChatAppearance;
  onChange: (next: ChatAppearance) => void;
  /** Bot chats have no terminal to match. */
  showMatchTerminal?: boolean;
}) {
  const patch = (next: Partial<ChatAppearance>) => onChange({ ...appearance, ...next });
  const appSize = appFontSize();
  const fonts = useInstalledFonts();
  const isDefault = JSON.stringify(appearance) === JSON.stringify(DEFAULT_CHAT_APPEARANCE);
  return (
    <>
        {showMatchTerminal && (
          <Row
            title="Match terminal interface"
            detail="Use terminal font and colors across chat."
          >
            <Toggle label="Toggle match terminal interface" checked={appearance.matchTerminal} onChange={(on) => patch({ matchTerminal: on })} />
          </Row>
        )}
        <Row title="Contrast" detail="Adjust text contrast against the background.">
          <div className="chat-settings-contrast">
            <span>Softer</span>
            <input
              type="range"
              min={CHAT_CONTRAST_RANGE.min}
              max={CHAT_CONTRAST_RANGE.max}
              step={1}
              value={appearance.contrast}
              aria-label="Chat contrast"
              onChange={(e) => patch({ contrast: Number(e.target.value) })}
              onDoubleClick={() => patch({ contrast: 100 })}
            />
            <span>Sharper</span>
            <b>{appearance.contrast}</b>
          </div>
        </Row>
        <div className="settings-control-row chat-settings-font" data-settings-key="font-family">
          <div className="settings-control-copy">
            <span>Font family</span>
            <small>Font for messages, activity, and input.</small>
          </div>
          <div className="settings-control">
            <Dropdown
              options={[
                { value: 'system', label: 'System font' },
                { value: 'app', label: 'Same as app' },
                { value: 'terminal', label: 'Same as terminal' },
                // The font picked earlier stays listed even if it was uninstalled since.
                ...(['app', 'system', 'terminal'].includes(appearance.font) || fonts?.includes(appearance.font)
                  ? []
                  : [{ value: appearance.font, label: appearance.font }]),
                ...(fonts ?? []).map((family) => ({ value: family, label: family })),
              ]}
              value={appearance.font}
              onChange={(val) => patch({ font: val as ChatFontChoice })}
              ariaLabel="Chat font family"
              menuMaxHeight={360}
            />
          </div>
          <div
            className="chat-settings-font-preview"
            style={{ '--chat-preview-font': appearance.matchTerminal ? FONT_STACKS.terminal : fontStack(appearance.font) } as React.CSSProperties}
          >
            The quick brown fox jumps over the lazy dog. <code>fontFamily</code>
          </div>
        </div>
        <Row
          title="Text size"
          detail={`Message and input font size (default: ${appSize}px).`}
        >
          <PxInput
            label="Chat text size"
            value={appearance.fontSize ?? appSize}
            min={CHAT_FONT_SIZE_RANGE.min}
            max={CHAT_FONT_SIZE_RANGE.max}
            onChange={(n) => patch({ fontSize: n === appSize ? null : n })}
          />
        </Row>
        <Row title="Code text size" detail={`Code block and output font size (default: ${DEFAULT_CHAT_APPEARANCE.codeFontSize}px).`}>
          <PxInput
            label="Chat code text size"
            value={appearance.codeFontSize}
            min={CHAT_CODE_FONT_SIZE_RANGE.min}
            max={CHAT_CODE_FONT_SIZE_RANGE.max}
            onChange={(n) => patch({ codeFontSize: n })}
          />
        </Row>
        <Row title="Chat width" detail="Width of the message column and composer.">
          <Segmented<ChatWidthChoice>
            label="Chat width"
            value={appearance.width}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'wide', label: 'Wide' },
              { value: 'full', label: 'Full' },
            ]}
            onChange={(width) => patch({ width })}
          />
        </Row>
        <Row title="Reset chat appearance" detail="Restore default appearance settings.">
          <button type="button" className="settings-secondary" disabled={isDefault} onClick={() => onChange({ ...DEFAULT_CHAT_APPEARANCE })}>
            Reset
          </button>
        </Row>
    </>
  );
}

function SnapShotsCard() {
  const settings = useStore(chatSnapshotSettings);
  const regError = useStore(snapshotRegistrationError);
  const capturing = useStore(snapshotCapturing);
  const appShortcuts = useStore(userShortcuts);
  const [recording, setRecording] = useState(false);

  const patch = (next: Partial<typeof settings>) => chatSnapshotSettings.set({ ...settings, ...next });

  const canonicalSnapshot = canonicalShortcutString(settings.shortcut);
  const appConflict = canonicalSnapshot
    ? (appShortcuts || []).find((s) => s && canonicalShortcutString(s.keys) === canonicalSnapshot)
    : undefined;

  useEffect(() => {
    if (!recording) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecording(false);
        return;
      }
      const accel = formatAcceleratorFromKeyboardEvent(event);
      if (!accel) return;
      patch({ shortcut: accel });
      setRecording(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, settings]);

  const shortcutOptions = (CHAT_SNAPSHOT_SHORTCUT_PRESETS as readonly string[]).includes(settings.shortcut)
    ? CHAT_SNAPSHOT_SHORTCUT_PRESETS.map((value) => ({ value, label: formatShortcutLabel(value) }))
    : [
        { value: settings.shortcut, label: `${formatShortcutLabel(settings.shortcut)} (custom)` },
        ...CHAT_SNAPSHOT_SHORTCUT_PRESETS.map((value) => ({ value, label: formatShortcutLabel(value) })),
      ];

  return (
    <Card
      title="SnapShots"
      subtitle="Press a global shortcut to capture a window, part of the screen or the whole screen, draw on it, and add it to your active chat."
    >
      <Row
        title="Enable SnapShots"
        detail={regError ? <span className="chat-settings-error">{regError}</span> : 'Listen globally for the SnapShot shortcut while Spacron is running.'}
      >
        <Toggle
          label="Toggle SnapShots"
          checked={settings.enabled}
          onChange={(enabled) => patch({ enabled })}
        />
      </Row>
      <Row
        title="Shortcut"
        detail={
          appConflict ? (
            <span className="chat-settings-error">
              Conflicts with Spacron shortcut "{appConflict.label}" ({formatShortcutLabel(appConflict.keys)}). Pick a different key so it doesn&apos;t override it.
            </span>
          ) : (
            'Pick a preset or click Record and press a key combination (Esc to cancel).'
          )
        }
      >
        <div className="chat-settings-snapshot-shortcut">
          <Dropdown
            options={shortcutOptions}
            value={settings.shortcut}
            ariaLabel="SnapShot shortcut"
            onChange={(value) => patch({ shortcut: value })}
          />
          <button
            type="button"
            className={`settings-secondary${recording ? ' active' : ''}`}
            onClick={() => setRecording((v) => !v)}
          >
            {recording ? 'Press keys…' : 'Record'}
          </button>
        </div>
      </Row>
      <Row title="What to capture" detail="The window in front, a box you drag, or the whole screen the mouse is on.">
        <Segmented<ChatSnapshotTarget>
          label="What to capture"
          value={settings.target}
          options={[
            { value: 'window', label: 'Window' },
            { value: 'area', label: 'Area' },
            { value: 'screen', label: 'Screen' },
          ]}
          onChange={(target) => patch({ target })}
        />
      </Row>
      <Row title="Draw on it first" detail="Open the picture to mark it up before it goes to the chat.">
        <Toggle
          label="Toggle drawing on SnapShots"
          checked={settings.draw}
          onChange={(draw) => patch({ draw })}
        />
      </Row>
      <Row title="Include app text" detail="For windows only. Also read the captured window's accessibility controls and text (falls back to screenshot-only on slow apps).">
        <Toggle
          label="Toggle include app text"
          checked={settings.includeAppText}
          onChange={(includeAppText) => patch({ includeAppText })}
        />
      </Row>
      <Row title="Shutter sound" detail="Play a subtle click when a SnapShot is taken.">
        <Toggle
          label="Toggle SnapShot sound"
          checked={settings.sound}
          onChange={(sound) => patch({ sound })}
        />
      </Row>
      <Row title="Capture flash" detail="Briefly highlight the window border when a SnapShot attaches.">
        <Toggle
          label="Toggle SnapShot flash"
          checked={settings.flash}
          onChange={(flash) => patch({ flash })}
        />
      </Row>
      <Row title="Test SnapShot" detail="Tries your choices above. With Window, that is Spacron while this page is open.">
        <button
          type="button"
          className="settings-secondary"
          disabled={capturing}
          onClick={() => void captureDesktopSnapshot({ focusWindow: false })}
        >
          {capturing ? 'Capturing…' : 'Take SnapShot now'}
        </button>
      </Row>
    </Card>
  );
}

/** The user's saved prompts: add, change or delete the ones in every chat's `/` menu. */
function SavedPromptsCard() {
  const prompts = useStore(savedPrompts);
  const [form, setForm] = useState<{ id: string | null; name: string; text: string } | null>(null);
  const [error, setError] = useState('');

  function open(next: typeof form) {
    setForm(next);
    setError('');
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    try {
      if (form.id) updatePrompt(form.id, form.name, form.text);
      else savePrompt(form.text, form.name);
      open(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this prompt.');
    }
  }

  const editor = form && (
    <form key="form" className="chat-settings-prompt-form" onSubmit={save}>
      <input type="text" aria-label="Prompt name" placeholder="Name, such as review-my-code" maxLength={60} value={form.name}
        onChange={(event) => setForm({ ...form, name: event.currentTarget.value })} />
      <textarea autoFocus aria-label="Prompt text" rows={5} placeholder="What to send to the agent" value={form.text}
        onChange={(event) => setForm({ ...form, text: event.currentTarget.value })} />
      {error && <span role="alert" className="chat-settings-error">{error}</span>}
      <div className="chat-settings-prompt-actions">
        <button type="button" className="settings-secondary" onClick={() => open(null)}>Cancel</button>
        <button type="submit" className="settings-secondary" disabled={!form.text.trim()}>Save</button>
      </div>
    </form>
  );

  return (
    <Card title="Saved prompts" subtitle="Messages you send often. Type / in any chat to pick one, or use the bookmark under a message you sent to save it.">
      {prompts.map((prompt) => form?.id === prompt.id ? editor : (
        <Row key={prompt.id} title={`/${prompt.name}`} detail={<span className="chat-settings-prompt-text">{prompt.text}</span>}>
          <div className="chat-settings-prompt-actions">
            <button type="button" className="settings-secondary" aria-label={`Edit ${prompt.name}`} onClick={() => open({ ...prompt })}>Edit</button>
            <button type="button" className="settings-secondary" aria-label={`Delete ${prompt.name}`} onClick={() => deletePrompt(prompt.id)}>Delete</button>
          </div>
        </Row>
      ))}
      {form && !form.id ? editor : (
        <Row title="New prompt" detail="API keys are taken out before a prompt is saved.">
          <button type="button" className="settings-secondary" onClick={() => open({ id: null, name: '', text: '' })}>Add prompt</button>
        </Row>
      )}
    </Card>
  );
}

export default function ChatSettingsPane({ onOpenAgents }: { onOpenAgents: () => void }) {
  const appearance = useStore(chatAppearance);
  const scrollOnSend = useStore(chatScrollToLatestOnSend);
  const pageSize = useStore(settledPageSize);
  const retentionDays = useStore(chatRetentionDays);
  const standaloneRetentionDays = useStore(standaloneChatRetentionDays);
  const openIn = useStore(subagentOpenIn);
  const standaloneAccess = useStore(standaloneChatDefaultAccess);
  const spellcheck = useStore(chatComposerSpellcheck);
  const inlineVisuals = useStore(chatInlineVisuals);
  const queueFollowUps = useStore(chatQueueFollowUps);
  const markNew = useStore(chatMarkNewMessages);
  const autoNames = useStore(chatAutoNames);
  const modelNames = useStore(chatModelNames);
  const timestamps = useStore(chatShowTimestamps);
  const showWorkspace = useStore(chatShowWorkspace);
  const suggested = useStore(chatSuggestedPrompts);
  const toolCallsVisibility = useStore(chatToolCallsVisibility);
  const turnDiffs = useStore(chatTurnDiffs);
  const pullRequests = useStore(chatPullRequests);
  const ciLines = useStore(chatCiLines);
  const linkPreviews = useStore(chatLinkPreviews);
  const usageContinue = useStore(chatUsageAutoContinue);
  const permissionMode = useStore(agentPermissionMode);
  const defaultAccess = useStore(chatDefaultAccessMode);
  const followUpSuggestions = useStore(chatFollowUpSuggestions);
  const tokenSaverOn = useStore(tokenSaver);
  const autoAnswerInline = useStore(chatAutoAnswerInline);
  const cmdOverrides = useStore(agentCmdOverrides);
  const defaultArgs = useStore(agentDefaultArgs);
  const defaultEnv = useStore(agentDefaultEnv);

  useStore(usageState);
  useStore(customAgents);
  useStore(removedPresetAgents);
  useStore(acpExplicitCommands);
  useStore(acpDisabledCommands);
  useStore(acpRegistryEnabled);
  useStore(acpCommandOverrides);
  useStore(discoveredAcpCommands);
  useStore(detectedCliPermissions);
  useEffect(() => {
    void refreshUsage();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshUsage();
    }, PANEL_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const agents = getAgentRoster().map(({ command, name }) => {
    // Chats run on the structured protocol where the agent has it; the rest run in a terminal.
    const access = structuredChatAgentFor(command) ? structuredAccessFor(command) : null;
    const permission = access
      ? { ask: 'Asks for approval', auto: 'Auto', 'full-access': 'Full access' }[access]
      : MODE_LABEL[effectiveAgentMode(command, permissionMode, {
        agentCmdOverrides: cmdOverrides, agentDefaultArgs: defaultArgs, agentDefaultEnv: defaultEnv,
      })];
    return { command, name: CHAT_AGENT_NAMES[command] ?? name, permission };
  });

  return (
    <>
      <Card title="Appearance">
        <ChatAppearanceRows appearance={appearance} onChange={(next) => chatAppearance.set(next)} />
      </Card>

      <Card title="Turn activity">
        <Row title="Tool calls in chat" detail="Show all tool calls, or hide completed ones once they succeed and keep only running or failed calls.">
          <Segmented<ChatToolCallsVisibility>
            label="Tool calls in chat"
            value={toolCallsVisibility}
            options={[
              { value: 'all', label: 'Show all' },
              { value: 'hide-successful', label: 'Hide successful' },
            ]}
            onChange={chatToolCallsVisibility.set}
          />
        </Row>
        <Row title="Turn diffs" detail="Show file edits and line counts after each turn.">
          <Toggle label="Toggle turn diffs" checked={turnDiffs} onChange={chatTurnDiffs.set} />
        </Row>
        <Row title="Opened pull requests" detail="Show pull requests opened by agents.">
          <Toggle label="Toggle opened pull requests" checked={pullRequests} onChange={chatPullRequests.set} />
        </Row>
        <Row title="CI result lines" detail="Show CI check results on opened pull requests.">
          <Toggle label="Toggle CI result lines" checked={ciLines} onChange={chatCiLines.set} />
        </Row>
      </Card>

      <Card>
        <Row title="Inline visuals" detail="Allow agents to render inline charts and interactive mockups.">
          <Toggle label="Toggle inline visuals" checked={inlineVisuals} onChange={chatInlineVisuals.set} />
        </Row>
      </Card>

      <SavedPromptsCard />

      <SnapShotsCard />

      <Card title="Subagents">
        <Row title="Open subagent chats in" detail="Ctrl-click or middle-click to open in the other view. Terminal agents always open in the main view.">
          <Dropdown
            options={[{ value: 'side', label: 'Side panel' }, { value: 'main', label: 'Main view' }]}
            value={openIn}
            onChange={(value) => subagentOpenIn.set(value === 'main' ? 'main' : 'side')}
            ariaLabel="Open subagent chats in"
          />
        </Row>
      </Card>

      <Card title="No-project chat">
        <Row userOnly title="No-project chat access" detail="Default for new no-project chats. You can change access for an individual chat in its composer. Available modes depend on the agent.">
          <Dropdown
            options={[
              { value: 'ask', label: 'Ask for approval' },
              { value: 'auto', label: 'Auto' },
              { value: 'full-access', label: 'Full access' },
            ]}
            value={standaloneAccess}
            onChange={(value) => standaloneChatDefaultAccess.set(value === 'auto' || value === 'full-access' ? value : 'ask')}
            ariaLabel="No-project chat access"
            menuClassName="user-only"
          />
        </Row>
      </Card>

      <SchedulingCard />

      <AutoSettleCard />

      <Card title="Chat history" subtitle="Settled chats stay searchable. Choosing a deletion period permanently removes eligible chats based on their last activity, including chats already past that limit.">
        <Row title="Settled chats per page" detail="Choose how many chats appear at first and each time you select Show more.">
          <Segmented<string>
            label="Settled chats per page"
            value={String(pageSize)}
            options={SETTLED_PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
            onChange={(value) => settledPageSize.set(Number(value))}
          />
        </Row>
        <Row title="Delete old project chats" detail="Keep project chats indefinitely or delete inactive ones automatically.">
          <Dropdown
            value={String(retentionDays)}
            options={CHAT_RETENTION_CHOICES.map((days) => ({ value: String(days), label: days ? `${days} days` : 'Never' }))}
            onChange={(value) => chatRetentionDays.set(Number(value))}
            ariaLabel="Delete project chats after"
          />
        </Row>
        <Row title="Delete old no-project chats" detail="Permanently remove inactive conversations while keeping pinned chats, open chats, and files the agent created.">
          <Dropdown
            value={String(standaloneRetentionDays)}
            options={CHAT_RETENTION_CHOICES.map((days) => ({ value: String(days), label: days ? `${days} days` : 'Never' }))}
            onChange={(value) => standaloneChatRetentionDays.set(Number(value))}
            ariaLabel="Delete no-project chats after"
          />
        </Row>
      </Card>

      <Card title="Behavior">
        <Row
          userOnly
          title="Default access for new chats"
          detail="Applied when a chat starts. Inherit uses the per-agent permissions below."
        >
          <Dropdown
            options={[
              { value: 'inherit', label: 'Inherit from Agents' },
              { value: 'supervised', label: 'Asks for approval' },
              { value: 'auto-edits', label: 'Auto-edit files' },
              { value: 'auto', label: 'Auto' },
              { value: 'full-access', label: 'Full access' },
            ]}
            menuClassName="user-only"
            value={defaultAccess}
            onChange={(value) => chatDefaultAccessMode.set(value as ChatAccessMode)}
            ariaLabel="Default access for new chats"
          />
        </Row>
        <Row
          title="Answer safe read-only requests automatically"
          detail="Auto-approves reads and searches in ACP, Claude and Pi chats; commands and edits still ask."
        >
          <Toggle
            label="Toggle automatic read-only answers"
            checked={autoAnswerInline}
            onChange={chatAutoAnswerInline.set}
          />
        </Row>
        <Row
          title="Suggested follow-ups"
          detail={
            tokenSaverOn
              ? 'Ask the active agent model for a next-message suggestion in chats and bots. Press Right Arrow in an empty composer to accept. Currently paused because Token saver is on in Settings → Agents.'
              : 'Ask the active agent model for a next-message suggestion in chats and bots. Press Right Arrow in an empty composer to accept. Does not run while Token saver is on.'
          }
        >
          <Toggle label="Toggle suggested follow-ups" checked={followUpSuggestions} onChange={chatFollowUpSuggestions.set} />
        </Row>
        <Row title="Permissions for new sessions" detail="Chat permissions follow Default access for new chats. CLI permissions come from Settings → Agents.">
          <button type="button" className="chat-settings-link" onClick={onOpenAgents}>Settings → Agents</button>
        </Row>
        {agents.map(({ command: preset, name, permission }) => (
          <div key={`perm-${preset}`} className="settings-control-row chat-settings-perm">
            <div className="settings-control-copy"><span>{name}</span></div>
            <div className="settings-control">
              <span className="chat-settings-muted">
                {permission}
              </span>
            </div>
          </div>
        ))}
        <Row
          title="Continue chats automatically when a usage limit resets"
          detail="Automatically continue chats when quota limits reset."
        >
          <Toggle label="Toggle continue after usage limits" checked={usageContinue} onChange={chatUsageAutoContinue.set} />
        </Row>
        <Row
          title="Queue follow-ups"
          detail="Queue follow-up messages while an agent is actively working."
        >
          <Toggle label="Toggle queue follow-ups" checked={queueFollowUps} onChange={chatQueueFollowUps.set} />
        </Row>
        <Row title="Scroll to latest when sending" detail="Jump to latest message when sending.">
          <Toggle label="Toggle scroll to latest when sending" checked={scrollOnSend} onChange={chatScrollToLatestOnSend.set} />
        </Row>
        <Row title="Mark new messages when returning to a chat" detail="Mark unread messages received while away.">
          <Toggle label="Toggle mark new messages" checked={markNew} onChange={chatMarkNewMessages.set} />
        </Row>
        <Row title="Chat names" detail="Name each new chat from its first message. Renaming always wins.">
          <Toggle label="Toggle automatic chat names" checked={autoNames} onChange={chatAutoNames.set} />
        </Row>
        <Row title="Model-written chat names" detail="Ask your AI provider for a short title after the first message. Sends that message to the provider and uses a few credits per chat. Needs Chat names on. Chats outside a project are titled by their own agent instead, while Chat names is on.">
          <Toggle label="Toggle model-written chat names" checked={modelNames} onChange={chatModelNames.set} />
        </Row>
        <Row title="Link previews" detail="Show preview cards when hovering web links.">
          <Toggle label="Toggle link previews" checked={linkPreviews} onChange={chatLinkPreviews.set} />
        </Row>
        <Row title="Spellcheck and autocorrect" detail="Check spelling in the chat input.">
          <Toggle label="Toggle spellcheck and autocorrect" checked={spellcheck} onChange={chatComposerSpellcheck.set} />
        </Row>
        <Row title="Show timestamps" detail="Keep dates and times visible instead of showing them on hover.">
          <Toggle label="Toggle timestamps" checked={timestamps} onChange={chatShowTimestamps.set} />
        </Row>
        <Row title="Show worktree and branch" detail="Under the message box of project chats, show whether the chat works in a worktree or the main checkout, and its branch.">
          <Toggle label="Toggle worktree and branch" checked={showWorkspace} onChange={chatShowWorkspace.set} />
        </Row>
        <Row title="Suggested prompts" detail="Show starter suggestions in empty chats.">
          <Toggle label="Toggle suggested prompts" checked={suggested} onChange={chatSuggestedPrompts.set} />
        </Row>
      </Card>
    </>
  );
}
