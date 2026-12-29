import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { useStore } from '$lib/react/useStore';
import { favouriteAgentCommands, isFavouriteAgent, toggleFavouriteAgent } from '$lib/stores/agentFavourites';
import { favouriteModels, isFavouriteModel, sortModelsByFavourite, toggleFavouriteModel } from '$lib/stores/modelFavourites';
import { customAgentModels } from '$lib/stores/settings';
import {
  addCustomAgentModel,
  customModelsForAgent,
  hasCustomModel,
  mergeCustomAgentModels,
  normalizeCustomModelSlug,
  removeCustomAgentModel,
} from '$lib/services/custom-agent-models';
import { openAgentInstallDocs } from '$lib/services/agent-install';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import type { ModelToggleId, ModelToggleSpec } from '$lib/services/model-toggles';
import { REASONING_LABELS } from '$lib/services/orchestrator/reasoning-levels';
import {
  loadStructuredAgentModels,
  loadTerminalAgentModels,
  peekTerminalAgentModels,
  resolveStructuredAgentModels,
  useStructuredAgentCatalog,
  useTerminalAgentCatalog,
} from '$lib/services/structured-chat/agent-catalog';
import { claudeCatalogId, modelCatalogNote, modelCatalogStatus, modelCatalogVersion, selectedModelIssue } from '$lib/services/structured-chat/model-catalog';
import { commandForStructuredAgent, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
import type { StructuredChatState } from '$lib/services/structured-chat/provider';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { usePopoverLayout } from './usePopoverLayout';
import './StructuredAgentModelPicker.css';

function effortLabel(value: string): string {
  if (value === 'xhigh') return 'Extra High';
  return REASONING_LABELS[value as keyof typeof REASONING_LABELS] ?? value.charAt(0).toUpperCase() + value.slice(1);
}

function modelName({ label, id }: AgentProviderModel): string {
  const raw = id.split('/').pop() ?? id;
  let name = (label === id ? raw : label).trim() || raw;
  const provider = providerName(id);
  if (provider && name.toLowerCase().startsWith(provider.toLowerCase())) {
    name = name.slice(provider.length).replace(/^[\s.:/-]+/, '') || name;
  }
  const claude = /^(?:claude[- ]+)?(opus|sonnet|haiku|fable)\b(?:[- ]+(\d+)(?:[.-](\d{1,2}))?)?/i;
  const match = [name, raw].map(value => value.match(claude)).find(m => m?.[2]) ?? name.match(claude);
  if (match) {
    const [, family, major, minor] = match;
    const version = major ? ' ' + major + (minor ? '.' + minor : '') : '';
    return 'Claude ' + family[0].toUpperCase() + family.slice(1).toLowerCase() + version
      + (/\[1m\]|\b1m\b/i.test(name + ' ' + raw) ? ' (1M)' : '');
  }
  if (/^gpt[- ]?\d/i.test(name)) {
    return name.replace(/^gpt[- ]?/i, 'GPT-').replace(/\s+/g, '-').replace(/-([a-z])/g, (_, c: string) => '-' + c.toUpperCase());
  }
  return name;
}

function providerName(id: string): string {
  if (!id.includes('/')) return '';
  const provider = id.split('/')[0];
  return provider === 'github-copilot' ? 'GitHub Copilot' : provider.replace(/(^|-)(\w)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
}

export interface StructuredAgentModelPickerProps {
  activeAgent: StructuredChatAgent;
  activeModel: string | null;
  /** Name for `activeModel` when the agent's list spells its id differently. */
  activeLabel?: string | null;
  activeEffort: string | null;
  liveState: StructuredChatState | null;
  cwd?: string | null;
  toggles?: (ModelToggleSpec & { on: boolean })[];
  disabled?: boolean;
  applying?: boolean;
  error?: string | null;
  onSelect: (agent: StructuredChatAgent, model: string | null, effort: string | null) => void;
  /** Launch a terminal-only agent (or a chat-capable agent's native CLI) inside this thread's terminal. */
  onSelectTerminal?: (command: string, model: string | null, effort: string | null) => void;
  onToggle?: (id: ModelToggleId, on: boolean) => void;
}

export default function StructuredAgentModelPicker({
  activeAgent,
  activeModel,
  activeLabel = null,
  activeEffort,
  liveState,
  cwd = null,
  toggles = [],
  disabled = false,
  applying = false,
  error = null,
  onSelect,
  onSelectTerminal,
  onToggle,
}: StructuredAgentModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [previewAgent, setPreviewAgent] = useState<StructuredChatAgent>(activeAgent);
  const [previewTerminalCommand, setPreviewTerminalCommand] = useState<string | null>(null);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [pendingSelection, setPendingSelection] = useState<{
    agent: StructuredChatAgent;
    model: string | null;
    effort: string | null;
  } | null>(null);
  const [refreshingAgent, setRefreshingAgent] = useState<string | null>(null);
  const [probedModels, setProbedModels] = useState<Partial<Record<StructuredChatAgent, AgentProviderModel[]>>>({});
  const [probedTerminalModels, setProbedTerminalModels] = useState<Record<string, AgentProviderModel[]>>({});
  const [loadingTerminalCommand, setLoadingTerminalCommand] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const menu = menuRef.current;
    const pane = root?.closest('.terminal-chat-view');
    if (!open || !root || !menu || !pane) return;
    const fit = () => {
      const bounds = pane.getBoundingClientRect();
      const trigger = root.getBoundingClientRect();
      const left = Math.max(0, bounds.left) + 8;
      const edge = Math.min(window.innerWidth, bounds.right) - 8;
      const width = Math.min(584, Math.max(0, edge - left));
      const right = Math.min(edge, Math.max(trigger.right, left + width));
      const top = Math.max(0, bounds.top) + 8;
      const bottom = Math.min(bounds.bottom - 8, window.innerHeight - 8, Math.max(trigger.top - 8, top + 230));
      menu.style.bottom = `${trigger.bottom - bottom}px`;
      menu.style.width = `${width}px`;
      menu.style.right = `${trigger.right - right}px`;
      menu.style.maxHeight = `${Math.max(0, bottom - top)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    observer.observe(root);
    const composer = root.closest('.terminal-chat-composer');
    if (composer) observer.observe(composer);
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [open]);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const catalog = useStructuredAgentCatalog();
  const terminalCatalog = useTerminalAgentCatalog();
  useStore(favouriteAgentCommands);
  const pins = useStore(favouriteModels);
  const customModelsMap = useStore(customAgentModels);
  const liveCatalogVersion = useStore(modelCatalogVersion);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (justOpened) {
      setPinnedOnly(pins.some(pin => catalog.some(entry => entry.installed && entry.command === pin.provider)));
      setExpanded(false);
      setPreviewAgent(activeAgent);
      setPreviewTerminalCommand(null);
      setQuery('');
    }
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    const raf = justOpened
      ? requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }))
      : null;
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, activeAgent]);

  useEffect(() => {
    if (!applying) setPendingSelection(null);
  }, [applying, activeAgent, activeModel, activeEffort]);

  useEffect(() => {
    if (disabled && !applying) setOpen(false);
  }, [disabled, applying]);

  const previewInstalled = catalog.some((entry) => entry.agent === previewAgent && entry.installed);

  // Warm the previewed agent's catalog from disk or its local connection.
  const [loadingAgent, setLoadingAgent] = useState<StructuredChatAgent | null>(null);
  useEffect(() => {
    if (!open) return;
    if (!previewInstalled) return;
    if (previewAgent === activeAgent && liveState?.models?.length) return;
    let cancelled = false;
    setLoadingAgent(previewAgent);
    void loadStructuredAgentModels(previewAgent, false, cwd).then((list) => {
      if (!cancelled && list.length) {
        setProbedModels((prev) => ({ ...prev, [previewAgent]: list }));
      }
    }).catch(() => {}).finally(() => {
      if (!cancelled) setLoadingAgent(null);
    });
    return () => { cancelled = true; };
  }, [open, previewAgent, previewInstalled, activeAgent, liveState?.models?.length, cwd]);

  // Warm the previewed terminal-only agent's models if its CLI exposes them.
  useEffect(() => {
    if (!open || !previewTerminalCommand || !onSelectTerminal) return;
    const cached = peekTerminalAgentModels(previewTerminalCommand);
    if (cached.length) {
      setProbedTerminalModels((prev) => ({ ...prev, [previewTerminalCommand]: cached }));
      return;
    }
    let cancelled = false;
    setLoadingTerminalCommand(previewTerminalCommand);
    void loadTerminalAgentModels(previewTerminalCommand, false).then((list) => {
      if (!cancelled && list.length) {
        setProbedTerminalModels((prev) => ({ ...prev, [previewTerminalCommand]: list }));
      }
    }).catch(() => {}).finally(() => {
      if (!cancelled) setLoadingTerminalCommand((cur) => (cur === previewTerminalCommand ? null : cur));
    });
    return () => { cancelled = true; };
  }, [open, previewTerminalCommand, onSelectTerminal]);

  const activeEntry = catalog.find((item) => item.agent === activeAgent) ?? catalog[0];
  const installedAgents = useMemo(() => catalog.filter((item) => item.installed), [catalog]);
  const uninstalledAgents = useMemo(() => catalog.filter((item) => !item.installed), [catalog]);
  const installedTerminalAgents = useMemo(
    () => (onSelectTerminal ? terminalCatalog.filter((item) => item.installed) : []),
    [terminalCatalog, onSelectTerminal],
  );
  const uninstalledTerminalAgents = useMemo(
    () => (onSelectTerminal ? terminalCatalog.filter((item) => !item.installed) : []),
    [terminalCatalog, onSelectTerminal],
  );
  const previewTerminalEntry = useMemo(
    () => (previewTerminalCommand ? installedTerminalAgents.find((item) => item.command === previewTerminalCommand) ?? null : null),
    [previewTerminalCommand, installedTerminalAgents],
  );
  const terminalModels = useMemo(() => {
    if (!previewTerminalEntry) return [];
    const rawList = probedTerminalModels[previewTerminalEntry.command]
      ?? peekTerminalAgentModels(previewTerminalEntry.command);
    const list = mergeCustomAgentModels(rawList, customModelsForAgent(customModelsMap, previewTerminalEntry.command));
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const cleaned = list.filter((m) => m.id !== 'default');
    if (!terms.length) return cleaned;
    return cleaned.filter((m) => {
      const fields = [modelName(m), m.label, m.id, previewTerminalEntry.name, previewTerminalEntry.command].join(' ').toLowerCase();
      return terms.every((term) => fields.includes(term));
    });
  }, [previewTerminalEntry, probedTerminalModels, query, customModelsMap, liveCatalogVersion]);
  const matchingTerminalAgents = useMemo(() => {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!terms.length || previewTerminalEntry || !onSelectTerminal) return [];
    return installedTerminalAgents.filter((entry) => {
      const fields = `${entry.name} ${entry.command} terminal cli`.toLowerCase();
      return terms.every((term) => fields.includes(term));
    });
  }, [query, previewTerminalEntry, installedTerminalAgents, onSelectTerminal]);

  const activeModels = useMemo(() => {
    const resolved = resolveStructuredAgentModels(activeAgent, liveState);
    const base = resolved.length ? resolved : (probedModels[activeAgent] ?? []);
    return mergeCustomAgentModels(base, customModelsForAgent(customModelsMap, commandForStructuredAgent(activeAgent)));
  }, [activeAgent, liveState, probedModels, customModelsMap, liveCatalogVersion]);

  const previewEntry = catalog.find((item) => item.agent === previewAgent) ?? activeEntry;
  const previewModels = useMemo(() => {
    const raw = previewAgent === activeAgent && liveState?.models.length && liveState.status !== 'starting'
      ? activeModels
      : probedModels[previewAgent] ?? (previewAgent === activeAgent ? activeModels : resolveStructuredAgentModels(previewAgent, null));
    const list = mergeCustomAgentModels(raw, customModelsForAgent(customModelsMap, commandForStructuredAgent(previewAgent)));
    return sortModelsByFavourite(list, commandForStructuredAgent(previewAgent));
  }, [previewAgent, activeAgent, activeModels, liveState, probedModels, pins, customModelsMap, liveCatalogVersion]);

  // Search and favorites span known catalogs without starting other CLI sessions.
  const filteredModels = useMemo(() => {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const all = terms.length > 0 || pinnedOnly;
    const sources = all ? installedAgents : previewEntry ? [previewEntry] : [];
    return sources.flatMap(({ agent, command, name }) => {
      const rawModels = agent === previewAgent ? previewModels
        : agent === activeAgent ? activeModels
        : probedModels[agent] ?? resolveStructuredAgentModels(agent, null);
      const models = mergeCustomAgentModels(rawModels, customModelsForAgent(customModelsMap, command));
      // Keep the persisted key for unpinning when Claude switches between a
      // family alias and a versioned runtime ID. Never merge distinct versions.
      const aliases = new Map<string, string>();
      if (agent === 'claude') {
        for (const pin of pins) {
          if (pin.provider !== command) continue;
          const id = claudeCatalogId(models, pin.modelId);
          if (id && id !== pin.modelId) aliases.set(id, pin.modelId);
        }
      }
      return models.flatMap(model => {
        if (model.id === 'default') return [];
        const pinId = aliases.get(model.id) ?? model.id;
        const fav = isFavouriteModel(command, pinId);
        if (!terms.length && pinnedOnly && !fav) return [];
        const title = modelName(model).toLowerCase();
        const fields = [title, model.label, model.id, providerName(model.id), name].join(' ').toLowerCase();
        if (!terms.every(term => fields.includes(term))) return [];
        const rank = terms.length ? (title.startsWith(terms.join(' ')) ? 2 : 0) + Number(fav) : 0;
        return [{ model, agent, command, name, fav, pinId, rank }];
      });
    }).sort((a, b) => b.rank - a.rank);
  }, [query, pinnedOnly, installedAgents, previewEntry, previewAgent, previewModels, activeAgent, activeModels, probedModels, pins, customModelsMap, liveCatalogVersion]);
  const collapsedModels = query.trim() ? filteredModels : filteredModels.filter(({ model, fav }) =>
    fav || model.id === activeModel || !/\b(?:legacy|deprecated)\b/i.test(model.label + ' ' + (model.description ?? '')));

  const visibleModels = expanded ? filteredModels : collapsedModels;

  const effectiveAgent = pendingSelection?.agent ?? activeAgent;
  const effectiveModel = pendingSelection ? pendingSelection.model : activeModel;
  const effectiveEffort = pendingSelection ? pendingSelection.effort : activeEffort;

  // Only an unpicked model reads as the default: a listed default must not
  // stand in for a chosen model the list doesn't contain.
  const selectedId = activeAgent === 'claude' ? claudeCatalogId(activeModels, activeModel) : activeModel;
  const selectedModels = effectiveAgent === activeAgent ? activeModels
    : probedModels[effectiveAgent] ?? resolveStructuredAgentModels(effectiveAgent, null);
  const effectiveSelectedId = effectiveAgent === 'claude' ? claudeCatalogId(selectedModels, effectiveModel) : effectiveModel;
  // "default" means no model was picked, so the trigger names the model that
  // default resolves to rather than falling back to the agent's own name.
  const unpicked = !activeModel || activeModel === 'default';
  const activeModelObj = activeModels.find((m) => m.id === selectedId && m.id !== 'default')
    ?? (unpicked ? activeModels.find((m) => m.isDefault && m.id !== 'default') ?? null : null)
    ?? activeModels.find((m) => m.id === selectedId) ?? null;
  const effectiveModelObj = selectedModels.find((m) => m.id === effectiveSelectedId)
    ?? (effectiveModel ? null : selectedModels.find((m) => m.isDefault) ?? null);
  const triggerModelLabel = activeModelObj && activeModelObj.id !== 'default'
    ? modelName(activeModelObj).replace(/^Claude /, '')
    : activeModel && activeModel !== 'default'
      ? modelName({ id: activeModel, label: activeLabel || activeModel }).replace(/^Claude /, '')
      : activeEntry?.name ?? 'Choose agent';

  const fast = toggles.find(toggle => toggle.id === 'fast');
  // Codex Ultra is a reasoning level, not Claude's Ultracode workflow.
  const ultracode = activeAgent === 'claude' ? toggles.find(toggle => toggle.id === 'ultra') : undefined;
  const locked = disabled || applying || !onToggle || effectiveAgent !== activeAgent || effectiveModel !== activeModel;
  const footerModel = effectiveModelObj;
  const footerEfforts = (footerModel?.reasoningEfforts ?? []).filter((e) => e !== 'default');
  const currentFooterEffort = effectiveEffort && effectiveEffort !== 'default'
    ? effectiveEffort : footerModel?.defaultReasoningEffort ?? null;

  const catalogStatus = previewAgent === activeAgent && liveState
    ? modelCatalogStatus(activeAgent, liveState)
    : null;
  const activeIsCustom = hasCustomModel(customModelsMap, commandForStructuredAgent(activeAgent), selectedId);
  const catalogNote = catalogStatus && !(catalogStatus.kind === 'loading' && visibleModels.length)
    ? modelCatalogNote(activeEntry?.name ?? activeAgent, catalogStatus, selectedModelIssue(catalogStatus, selectedId, activeEffort === 'default' ? null : activeEffort, activeIsCustom))
    : null;

  const customSlugCandidate = useMemo(() => {
    const slug = normalizeCustomModelSlug(query);
    if (!slug) return null;
    if (previewTerminalEntry) {
      const exists = terminalModels.some((m) => m.id.toLowerCase() === slug.toLowerCase());
      return exists ? null : slug;
    }
    if (!previewEntry?.installed) return null;
    const exists = previewModels.some((m) => m.id.toLowerCase() === slug.toLowerCase());
    return exists ? null : slug;
  }, [query, previewTerminalEntry, terminalModels, previewEntry, previewModels]);

  function addAndSelectCustomModel(slug: string) {
    if (previewTerminalEntry) {
      customAgentModels.update((map) => addCustomAgentModel(map, previewTerminalEntry.command, slug)?.next ?? map);
      setQuery('');
      pickTerminalAgent(previewTerminalEntry.command, slug, null);
      return;
    }
    if (!previewEntry) return;
    customAgentModels.update((map) => addCustomAgentModel(map, previewEntry.command, slug)?.next ?? map);
    setQuery('');
    pickAgentModel(previewEntry.agent, { id: slug, label: slug, description: 'Custom model' });
  }

  function pickAgentModel(targetAgent: StructuredChatAgent, model: AgentProviderModel | null) {
    const efforts = (model?.reasoningEfforts ?? []).filter((e) => e !== 'default');
    const nextEffort = targetAgent === effectiveAgent && effectiveEffort && efforts.includes(effectiveEffort as any)
      ? effectiveEffort
      : (model?.defaultReasoningEffort ?? efforts[0] ?? null);
    setPendingSelection({ agent: targetAgent, model: model?.id ?? null, effort: nextEffort ?? null });
    onSelect(targetAgent, model?.id ?? null, nextEffort ?? null);
    requestAnimationFrame(() => {
      const menu = menuRef.current;
      const level = menu?.querySelector<HTMLElement>('.structured-effort-btn.selected')
        ?? menu?.querySelector<HTMLElement>('.structured-effort-btn');
      level?.focus();
    });
  }

  function pickEffort(effort: string) {
    const targetModelId = effectiveModel ?? effectiveModelObj?.id ?? null;
    setPendingSelection({ agent: effectiveAgent, model: targetModelId, effort });
    onSelect(effectiveAgent, targetModelId, effort);
  }

  async function refreshModels() {
    if (previewTerminalEntry) {
      if (refreshingAgent) return;
      setRefreshingAgent(previewTerminalEntry.command);
      try {
        const fresh = await loadTerminalAgentModels(previewTerminalEntry.command, true);
        if (fresh.length) {
          setProbedTerminalModels((prev) => ({ ...prev, [previewTerminalEntry.command]: fresh }));
        }
      } catch {
        // CLI default stays available.
      } finally {
        setRefreshingAgent(null);
      }
      return;
    }
    if (!previewEntry?.installed || refreshingAgent) return;
    setRefreshingAgent(previewAgent);
    try {
      const fresh = await loadStructuredAgentModels(previewAgent, true, cwd);
      if (fresh.length) {
        setProbedModels((prev) => ({ ...prev, [previewAgent]: fresh }));
      }
    } catch {
      // Catalog note shows any cached fallback.
    } finally {
      setRefreshingAgent(null);
    }
  }

  const popoverStyle = usePopoverLayout({
    open,
    anchorRef: rootRef,
    preferredWidth: 584,
    minWidth: 220,
    preferredHeight: 352,
    align: 'right',
    gap: 8,
    margin: 8,
  });

  function pickTerminalAgent(command: string, modelId: string | null = null, effortVal: string | null = null) {
    if (!onSelectTerminal) return;
    setOpen(false);
    onSelectTerminal(command, modelId, effortVal);
  }

  return (
    <div className="terminal-chat-option structured-agent-picker" ref={rootRef}>
      <button
        type="button"
        className={`terminal-chat-pill model structured-agent-trigger${open ? ' open' : ''}${applying ? ' applying' : ''}`}
        title={catalogNote ?? `${activeEntry?.name ?? activeAgent} · Model & reasoning`}
        disabled={disabled || applying}
        aria-busy={applying}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <AgentBrandMark command={activeEntry?.command ?? activeAgent} name={activeEntry?.name ?? activeAgent} className="structured-agent-trigger-icon" />
        <span className="terminal-chat-pill-label">{triggerModelLabel}</span>
        {activeEffort && activeEffort !== 'default' && (
          <span className="terminal-chat-pill-effort">{effortLabel(activeEffort)}</span>
        )}
        {toggles.filter((t) => t.on).map((t) => (
          <span key={t.id} className="terminal-chat-pill-effort">{t.label}</span>
        ))}
        <svg className="terminal-chat-pill-caret" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {error && !open && <span className="terminal-chat-pill-error" role="status">{error}</span>}

      {open && (
        <div
          className="terminal-chat-menu right structured-agent-popover"
          ref={menuRef}
          style={popoverStyle}
          role="dialog"
          aria-label="Choose agent, model, and reasoning level"
          onKeyDownCapture={(event) => {
            const target = event.target as HTMLElement;
            const input = target instanceof HTMLInputElement;
            const moveRight = event.key === 'ArrowRight' && (!input || !target.value);
            const moveLeft = event.key === 'ArrowLeft' && (!input || !target.value);
            const region = target.closest('.structured-agent-list, .structured-model-pane, .structured-effort-strip');
            const rail = region?.classList.contains('structured-agent-list');
            const levels = region?.classList.contains('structured-effort-strip');
            const root = event.currentTarget;
            let next: HTMLElement | null = null;
            if (moveRight && !levels) next = rail ? searchRef.current : root.querySelector<HTMLElement>('.structured-effort-btn.selected') ?? root.querySelector<HTMLElement>('.structured-effort-btn');
            if (moveLeft && !rail) next = levels ? searchRef.current : root.querySelector<HTMLElement>('.previewing button, .structured-pins[aria-pressed=true]');
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const items = Array.from(region?.querySelectorAll<HTMLElement>('[role=option], [role=radio], .structured-pins, .structured-show-more') ?? []);
              const index = items.indexOf(target);
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              next = items[index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length] ?? null;
            }
            if (next) {
              event.preventDefault();
              event.stopPropagation();
              next.focus();
              return;
            }
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return;
            const row = visibleModels[Number(event.key) - 1];
            if (!row) return;
            event.preventDefault();
            event.stopPropagation();
            pickAgentModel(row.agent, row.model);
          }}
          onWheel={(event) => event.stopPropagation()}
        >
          <div className="structured-agent-columns">
            <div className="structured-agent-col structured-agent-list" role="listbox" aria-label="Agents">
              <button type="button" className="structured-pins" title="Favorites"
                aria-pressed={pinnedOnly} onClick={() => { setQuery(''); setPreviewTerminalCommand(null); setPinnedOnly(true); }}><span aria-hidden="true">&#9733;</span> Favorites</button>
              {installedAgents.map((entry) => {
                const selected = entry.agent === activeAgent;
                const previewing = !pinnedOnly && !previewTerminalCommand && entry.agent === previewAgent;
                const fav = isFavouriteAgent(entry.command);
                return (
                  <div
                    key={entry.agent}
                    className={`structured-agent-item${selected ? ' selected' : ''}${previewing ? ' previewing' : ''}`}
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={previewing}
                      title={entry.name}
                      aria-label={entry.name}
                      className="structured-agent-item-btn"
                      onClick={() => {
                        setPinnedOnly(false);
                        setExpanded(false);
                        setPreviewTerminalCommand(null);
                        setPreviewAgent(entry.agent);
                        setQuery('');
                      }}
                    >
                      <AgentBrandMark command={entry.command} name={entry.name} className="structured-agent-brand" />
                      <span className="structured-agent-name">{entry.name}</span>
                      {selected && <span className="structured-agent-active-dot" aria-label="Active" />}
                    </button>
                    <button
                      type="button"
                      className={`structured-star-btn${fav ? ' pinned' : ''}`}
                      aria-label={`${fav ? 'Unpin' : 'Pin'} ${entry.name}`}
                      title={fav ? 'Unpin agent' : 'Pin agent'}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleFavouriteAgent(entry.command);
                      }}
                    >
                      ★
                    </button>
                  </div>
                );
              })}

              {installedTerminalAgents.length > 0 && (
                <>
                  <div className="structured-agent-section-label">Terminal</div>
                  {installedTerminalAgents.map((entry) => {
                    const previewing = !pinnedOnly && previewTerminalCommand === entry.command;
                    const fav = isFavouriteAgent(entry.command);
                    return (
                      <div
                        key={`term:${entry.command}`}
                        className={`structured-agent-item is-terminal-only${previewing ? ' previewing' : ''}`}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={previewing}
                          title={`${entry.name} (Terminal)`}
                          aria-label={`${entry.name} (Terminal)`}
                          className="structured-agent-item-btn"
                          onClick={() => {
                            setPinnedOnly(false);
                            setExpanded(false);
                            setPreviewTerminalCommand(entry.command);
                            setQuery('');
                          }}
                        >
                          <AgentBrandMark command={entry.command} name={entry.name} className="structured-agent-brand" />
                          <span className="structured-agent-name">{entry.name}</span>
                          <span className="structured-agent-term-glyph" aria-hidden="true">&gt;_</span>
                        </button>
                        <button
                          type="button"
                          className={`structured-star-btn${fav ? ' pinned' : ''}`}
                          aria-label={`${fav ? 'Unpin' : 'Pin'} ${entry.name}`}
                          title={fav ? 'Unpin agent' : 'Pin agent'}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFavouriteAgent(entry.command);
                          }}
                        >
                          ★
                        </button>
                      </div>
                    );
                  })}
                </>
              )}

              {uninstalledAgents.map(entry => (
                <button key={entry.agent} type="button" className="structured-install-btn"
                  title={'Install ' + entry.name} aria-label={'Install ' + entry.name}
                  onClick={() => void openAgentInstallDocs(entry.command, entry.name)}>
                  <AgentBrandMark command={entry.command} name={entry.name} className="structured-agent-brand" />
                  <span className="structured-agent-name">{entry.name}</span>
                </button>
              ))}

              {uninstalledTerminalAgents.map(entry => (
                <button key={`term-install:${entry.command}`} type="button" className="structured-install-btn"
                  title={'Install ' + entry.name} aria-label={'Install ' + entry.name}
                  onClick={() => void openAgentInstallDocs(entry.command, entry.name)}>
                  <AgentBrandMark command={entry.command} name={entry.name} className="structured-agent-brand" />
                  <span className="structured-agent-name">{entry.name}</span>
                </button>
              ))}
            </div>

            <div className="structured-agent-col structured-model-pane">
              <div className="structured-model-header">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                  <circle cx="7" cy="7" r="5.5"/><path d="M11 11l4 4"/>
                </svg>
                <input
                  ref={searchRef}
                  type="search"
                  className="structured-model-search"
                  placeholder="Search models..." aria-label="Search models"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <button
                  type="button"
                  className="structured-refresh-btn"
                  title={`Refresh ${previewTerminalEntry?.name ?? previewEntry?.name ?? previewAgent} models`}
                  aria-label="Refresh models"
                  disabled={refreshingAgent === (previewTerminalEntry?.command ?? previewAgent)}
                  onClick={() => void refreshModels()}
                >
                  {refreshingAgent === (previewTerminalEntry?.command ?? previewAgent) ? '…' : '↻'}
                </button>
              </div>

              {!previewTerminalEntry && catalogNote && <div className="structured-model-note">{catalogNote}</div>}

              {previewTerminalEntry ? (
                <div className="structured-model-list" role="listbox" aria-label={`${previewTerminalEntry.name} terminal launch options`}>
                  <div className="structured-terminal-intro">
                    <span>{previewTerminalEntry.name} runs directly in this thread&apos;s terminal.</span>
                  </div>
                  <div className="structured-model-row-wrap">
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="structured-model-row structured-terminal-launch-row"
                      onClick={() => pickTerminalAgent(previewTerminalEntry.command, null, null)}
                    >
                      <AgentBrandMark command={previewTerminalEntry.command} name={previewTerminalEntry.name} className="structured-model-icon" />
                      <span className="structured-model-label">CLI default</span>
                      <small>Open in terminal</small>
                    </button>
                  </div>
                  {terminalModels.map((model) => {
                    const isCustom = hasCustomModel(customModelsMap, previewTerminalEntry.command, model.id);
                    return (
                      <div key={`tmodel:${model.id}`} className="structured-model-row-wrap">
                        <button
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="structured-model-row"
                          onClick={() => pickTerminalAgent(previewTerminalEntry.command, model.id, null)}
                        >
                          <AgentBrandMark command={previewTerminalEntry.command} name={previewTerminalEntry.name} className="structured-model-icon" />
                          <span className="structured-model-label" title={[model.label, model.id, model.description].filter(Boolean).join('\n')}>{modelName(model)}</span>
                          <small>{isCustom ? 'Custom' : 'Terminal'}</small>
                        </button>
                        {isCustom && (
                          <button
                            type="button"
                            className="structured-star-btn structured-custom-remove-btn"
                            aria-label={`Remove custom model ${model.id}`}
                            title="Remove custom model"
                            onClick={(event) => {
                              event.stopPropagation();
                              customAgentModels.update((map) => removeCustomAgentModel(map, previewTerminalEntry.command, model.id));
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {customSlugCandidate && (
                    <div className="structured-model-row-wrap">
                      <button
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="structured-model-row structured-custom-add-row"
                        onClick={() => addAndSelectCustomModel(customSlugCandidate)}
                      >
                        <span className="structured-model-label">Use custom model “{customSlugCandidate}”</span>
                        <small>+ Save</small>
                      </button>
                    </div>
                  )}
                  {loadingTerminalCommand === previewTerminalEntry.command && terminalModels.length === 0 && (
                    <div className="structured-model-status">Checking {previewTerminalEntry.name} models…</div>
                  )}
                </div>
              ) : (
              <div className="structured-model-list" role="listbox" aria-label="Models">
                {visibleModels.map(({ model, agent, command, name, fav, pinId }, index) => {
                  const selected = agent === effectiveAgent && model.id === effectiveSelectedId;
                  const isCustom = hasCustomModel(customModelsMap, command, model.id);
                  return (
                    <div key={agent + ':' + model.id} className={`structured-model-row-wrap${selected ? ' selected' : ''}${isCustom ? ' is-custom' : ''}`}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className="structured-model-row"
                        onClick={() => pickAgentModel(agent, model)}
                      >
                        <AgentBrandMark command={command} name={name} className="structured-model-icon" />
                        <span className="structured-model-label" title={[model.label, model.id, model.description].filter(Boolean).join('\n')}>{modelName(model)}</span>
                        {selected && <span aria-hidden="true">&#10003;</span>}
                        {isCustom ? <small className="structured-custom-badge">Custom</small> : agent === 'opencode' && <small>{providerName(model.id)}</small>}
                        {index < 9 && <kbd>{formatShortcutLabel(`Ctrl+${index + 1}`)}</kbd>}
                      </button>
                      {isCustom && (
                        <button
                          type="button"
                          className="structured-custom-remove-btn"
                          aria-label={`Remove custom model ${model.id}`}
                          title="Remove custom model"
                          onClick={(event) => {
                            event.stopPropagation();
                            customAgentModels.update((map) => removeCustomAgentModel(map, command, model.id));
                          }}
                        >
                          ×
                        </button>
                      )}
                      <button
                        type="button"
                        className={`structured-star-btn${fav ? ' pinned' : ''}`}
                        aria-label={`${fav ? 'Unpin' : 'Pin'} ${model.label}`}
                        title={fav ? 'Unpin model' : 'Pin model'}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleFavouriteModel(command, pinId);
                        }}
                      >
                        ★
                      </button>
                    </div>
                  );
                })}

                {customSlugCandidate && previewEntry && (
                  <div className="structured-model-row-wrap">
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="structured-model-row structured-custom-add-row"
                      onClick={() => addAndSelectCustomModel(customSlugCandidate)}
                    >
                      <AgentBrandMark command={previewEntry.command} name={previewEntry.name} className="structured-model-icon" />
                      <span className="structured-model-label">Use custom model “{customSlugCandidate}”</span>
                      <small>+ Save</small>
                    </button>
                  </div>
                )}

                {matchingTerminalAgents.map((entry) => (
                  <div key={`match-term:${entry.command}`} className="structured-model-row-wrap">
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="structured-model-row"
                      onClick={() => pickTerminalAgent(entry.command, null, null)}
                    >
                      <AgentBrandMark command={entry.command} name={entry.name} className="structured-model-icon" />
                      <span className="structured-model-label">{entry.name}</span>
                      <small>Terminal</small>
                    </button>
                  </div>
                ))}

                {collapsedModels.length < filteredModels.length && (
                  <button type="button" className="structured-show-more" aria-expanded={expanded}
                    onClick={() => setExpanded(value => !value)}>
                    {expanded ? 'Show less' : 'Show more'}
                  </button>
                )}
                {pinnedOnly && !query.trim() && !filteredModels.length && (
                  <div className="structured-model-status">No pinned models.</div>
                )}
                {filteredModels.length === 0 && matchingTerminalAgents.length === 0 && !customSlugCandidate && query.trim() && (
                  <div className="terminal-chat-menu-empty">No models match “{query.trim()}”</div>
                )}
                {!pinnedOnly && filteredModels.length === 0 && !query.trim() && (
                  <div className="structured-model-status">
                    {previewEntry?.installed === false
                      ? `${previewEntry.name} is not installed.`
                      : loadingAgent === previewAgent
                        ? `Loading ${previewEntry?.name ?? previewAgent}'s models…`
                        : previewAgent === 'claude'
                          ? 'Claude Code has no named models to show. Try refreshing.'
                          : `${previewEntry?.name ?? previewAgent} hasn't reported any models yet. Try refreshing.`}
                  </div>
                )}
              </div>
              )}
            </div>
              {!previewTerminalEntry && footerEfforts.length > 0 && (
                <div className="structured-effort-strip" role="radiogroup" aria-label="Reasoning level">
                  <span className="structured-effort-title">Reasoning<small>{footerModel && footerModel.id !== 'default' ? modelName(footerModel).replace(/^Claude /, '') : ''}</small></span>
                  <div className="structured-effort-pills">
                    {footerEfforts.map((effort) => {
                      const active = currentFooterEffort === effort;
                      return (
                        <button
                          key={effort}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`structured-effort-btn${active ? ' selected' : ''}`}
                          onClick={() => pickEffort(effort)}
                        >
                          {effortLabel(effort)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

          </div>

          <div className="structured-agent-footer">
            {previewTerminalEntry ? (
              <div className="structured-terminal-footer-row">
                <span className="structured-terminal-footer-cmd">{previewTerminalEntry.command}</span>
                <button
                  type="button"
                  className="structured-terminal-open-btn primary"
                  onClick={() => pickTerminalAgent(previewTerminalEntry.command, null, null)}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="2.5" />
                    <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
                  </svg>
                  Open in terminal
                </button>
              </div>
            ) : (
              <>
                <div className="structured-toggle-strip">
                  <div className="structured-speed" role="group" aria-label="Response speed">
                    <button type="button" className="structured-toggle-btn" aria-pressed={!fast?.on}
                      disabled={locked || !fast} onClick={() => fast?.on && onToggle?.('fast', false)}>
                      Standard
                    </button>
                    <button type="button" className="structured-toggle-btn" aria-pressed={!!fast?.on}
                      title={fast?.hint ?? 'Fast is unavailable for this model'}
                      disabled={locked || !fast} onClick={() => !fast?.on && onToggle?.('fast', true)}>
                      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                        <path d="M9 1 2 9h5l-1 6 8-9H9z" />
                      </svg>
                      Fast
                    </button>
                  </div>
                  <button type="button" className="structured-toggle-btn" aria-pressed={!!ultracode?.on}
                    title={ultracode?.hint ?? 'Ultracode is unavailable for this model'}
                    disabled={locked || !ultracode} onClick={() => onToggle?.('ultra', !ultracode?.on)}>
                    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor">
                      <rect x="1" y="1" width="5" height="5" rx="1" />
                      <path d="M3.5 6v4a2 2 0 0 0 2 2H10" />
                      <rect x="10" y="9" width="5" height="5" rx="1" />
                    </svg>
                    Ultracode
                  </button>
                </div>
                {onSelectTerminal && previewEntry?.installed && (
                  <button
                    type="button"
                    className="structured-terminal-open-btn"
                    title={`Open ${previewEntry.name} in terminal`}
                    onClick={() => pickTerminalAgent(
                      previewEntry.command,
                      previewAgent === effectiveAgent ? effectiveModel : null,
                      previewAgent === effectiveAgent ? effectiveEffort : null,
                    )}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3" y="4" width="18" height="16" rx="2.5" />
                      <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
                    </svg>
                    Terminal
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
