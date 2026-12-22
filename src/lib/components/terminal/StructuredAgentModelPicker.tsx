import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import { useStore } from '$lib/react/useStore';
import { favouriteAgentCommands, isFavouriteAgent, toggleFavouriteAgent } from '$lib/stores/agentFavourites';
import { favouriteModels, isFavouriteModel, sortModelsByFavourite, toggleFavouriteModel } from '$lib/stores/modelFavourites';
import { openAgentInstallDocs } from '$lib/services/agent-install';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import type { ModelToggleId, ModelToggleSpec } from '$lib/services/model-toggles';
import { REASONING_LABELS } from '$lib/services/orchestrator/reasoning-levels';
import {
  loadStructuredAgentModels,
  resolveStructuredAgentModels,
  useStructuredAgentCatalog,
} from '$lib/services/structured-chat/agent-catalog';
import { claudeCatalogId, modelCatalogNote, modelCatalogStatus, selectedModelIssue } from '$lib/services/structured-chat/model-catalog';
import { commandForStructuredAgent, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
import type { StructuredChatState } from '$lib/services/structured-chat/provider';
import './StructuredAgentModelPicker.css';

function effortLabel(value: string): string {
  if (value === 'xhigh') return 'Extra High';
  return REASONING_LABELS[value as keyof typeof REASONING_LABELS] ?? value.charAt(0).toUpperCase() + value.slice(1);
}

function modelName({ label, id }: AgentProviderModel): string {
  const raw = id.split('/').pop() ?? id;
  const name = (label === id ? raw : label).trim() || raw;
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
  onToggle,
}: StructuredAgentModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [previewAgent, setPreviewAgent] = useState<StructuredChatAgent>(activeAgent);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [refreshingAgent, setRefreshingAgent] = useState<StructuredChatAgent | null>(null);
  const [probedModels, setProbedModels] = useState<Partial<Record<StructuredChatAgent, AgentProviderModel[]>>>({});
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
      const width = Math.min(554, Math.max(0, bounds.width - 16));
      const right = Math.min(bounds.right - 8, Math.max(trigger.right, bounds.left + 8 + width));
      menu.style.width = `${width}px`;
      menu.style.right = `${trigger.right - right}px`;
      menu.style.maxHeight = `${Math.max(0, trigger.top - bounds.top - 16)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    observer.observe(root);
    const composer = root.closest('.terminal-chat-composer');
    if (composer) observer.observe(composer);
    return () => observer.disconnect();
  }, [open]);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const catalog = useStructuredAgentCatalog();
  useStore(favouriteAgentCommands);
  const pins = useStore(favouriteModels);

  useEffect(() => {
    if (!open) return;
    setPinnedOnly(false);
    setExpanded(false);
    setPreviewAgent(activeAgent);
    setQuery('');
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
    const raf = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, activeAgent]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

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

  const activeEntry = catalog.find((item) => item.agent === activeAgent) ?? catalog[0];
  const installedAgents = useMemo(() => catalog.filter((item) => item.installed), [catalog]);
  const uninstalledAgents = useMemo(() => catalog.filter((item) => !item.installed), [catalog]);

  const activeModels = useMemo(() => {
    const resolved = resolveStructuredAgentModels(activeAgent, liveState);
    return resolved.length ? resolved : (probedModels[activeAgent] ?? []);
  }, [activeAgent, liveState, probedModels]);

  const previewEntry = catalog.find((item) => item.agent === previewAgent) ?? activeEntry;
  const previewModels = useMemo(() => {
    const resolved = resolveStructuredAgentModels(previewAgent, previewAgent === activeAgent ? liveState : null);
    const list = probedModels[previewAgent] ?? resolved;
    const choices = previewAgent === 'claude' ? list.filter((m) => m.id !== 'default') : list;
    return sortModelsByFavourite(choices, commandForStructuredAgent(previewAgent));
  }, [previewAgent, activeAgent, liveState, probedModels, pins]);

  const previewCommand = previewEntry?.command ?? commandForStructuredAgent(previewAgent);
  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return previewModels.filter((model) =>
      (!pinnedOnly || isFavouriteModel(previewCommand, model.id)) &&
      [modelName(model), model.label, model.id, model.description, providerName(model.id)]
        .some(value => value?.toLowerCase().includes(q)));
  }, [query, previewModels, pinnedOnly, previewCommand, pins]);
  const visibleModels = !expanded && !query && ['claude', 'codex'].includes(previewAgent)
    ? filteredModels.slice(0, previewAgent === 'claude' ? 6 : 4)
    : filteredModels;

  // Only an unpicked model reads as the default: a listed default must not
  // stand in for a chosen model the list doesn't contain.
  const selectedId = activeAgent === 'claude' ? claudeCatalogId(activeModels, activeModel) : activeModel;
  const activeModelObj = activeModels.find((m) => m.id === selectedId)
    ?? (activeModel ? null : activeModels.find((m) => m.isDefault) ?? null);
  const triggerModelLabel = activeModelObj && activeModelObj.id !== 'default'
    ? modelName(activeModelObj).replace(/^Claude /, '')
    : activeModel && activeModel !== 'default'
      ? modelName({ id: activeModel, label: activeLabel || activeModel }).replace(/^Claude /, '')
      : activeEntry?.name ?? 'Choose agent';

  const footerModel = previewAgent === activeAgent
    ? (activeModelObj ?? previewModels.find((m) => m.isDefault) ?? previewModels[0] ?? null)
    : (previewModels.find((m) => m.isDefault) ?? previewModels[0] ?? null);
  const footerEfforts = (footerModel?.reasoningEfforts ?? []).filter((e) => e !== 'default');
  const currentFooterEffort = previewAgent === activeAgent
    ? (activeEffort && activeEffort !== 'default' ? activeEffort : footerModel?.defaultReasoningEffort ?? null)
    : (footerModel?.defaultReasoningEffort ?? footerEfforts[0] ?? null);

  const catalogStatus = previewAgent === activeAgent && liveState
    ? modelCatalogStatus(activeAgent, liveState)
    : null;
  const catalogNote = catalogStatus
    ? modelCatalogNote(activeEntry?.name ?? activeAgent, catalogStatus, selectedModelIssue(catalogStatus, selectedId, activeEffort === 'default' ? null : activeEffort))
    : null;

  function pickAgentModel(targetAgent: StructuredChatAgent, model: AgentProviderModel | null) {
    const efforts = (model?.reasoningEfforts ?? []).filter((e) => e !== 'default');
    const nextEffort = targetAgent === activeAgent && activeEffort && efforts.includes(activeEffort as any)
      ? activeEffort
      : (model?.defaultReasoningEffort ?? efforts[0] ?? null);
    setOpen(false);
    onSelect(targetAgent, model?.id ?? null, nextEffort ?? null);
  }

  function pickEffort(effort: string) {
    if (previewAgent === activeAgent) {
      onSelect(activeAgent, activeModel ?? activeModelObj?.id ?? null, effort);
      return;
    }
    const targetModel = previewModels.find((m) => m.isDefault) ?? previewModels[0] ?? null;
    setOpen(false);
    onSelect(previewAgent, targetModel?.id ?? null, effort);
  }

  async function refreshModels() {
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

  return (
    <div className="terminal-chat-option structured-agent-picker" ref={rootRef}>
      <button
        type="button"
        className={`terminal-chat-pill model structured-agent-trigger${open ? ' open' : ''}${applying ? ' applying' : ''}`}
        title={catalogNote ?? `${activeEntry?.name ?? activeAgent} · Model & reasoning`}
        disabled={disabled}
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
          role="dialog"
          aria-label="Choose agent, model, and reasoning level"
          onKeyDownCapture={(event) => {
            if (!event.ctrlKey || event.altKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return;
            const model = visibleModels[Number(event.key) - 1];
            if (!model) return;
            event.preventDefault();
            event.stopPropagation();
            pickAgentModel(previewAgent, model);
          }}
          onWheel={(event) => event.stopPropagation()}
        >
          <div className="structured-agent-columns">
            <div className="structured-agent-col structured-agent-list" role="listbox" aria-label="Agents">
              <button type="button" className="structured-pins" title="Show pinned models for this agent"
                aria-pressed={pinnedOnly} onClick={() => setPinnedOnly(!pinnedOnly)}>&#9733;</button>
              {installedAgents.map((entry) => {
                const selected = entry.agent === activeAgent;
                const previewing = entry.agent === previewAgent;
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
                        setExpanded(false);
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

              {uninstalledAgents.map(entry => (
                <button key={entry.agent} type="button" className="structured-install-btn"
                  title={'Install ' + entry.name} aria-label={'Install ' + entry.name}
                  onClick={() => void openAgentInstallDocs(entry.command, entry.name)}>
                  <AgentBrandMark command={entry.command} name={entry.name} className="structured-agent-brand" />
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
                  title={`Refresh ${previewEntry?.name ?? previewAgent} models`}
                  aria-label="Refresh models"
                  disabled={refreshingAgent === previewAgent}
                  onClick={() => void refreshModels()}
                >
                  {refreshingAgent === previewAgent ? '…' : '↻'}
                </button>
              </div>

              {catalogNote && <div className="structured-model-note">{catalogNote}</div>}

              <div className="structured-model-list" role="listbox" aria-label="Models">
                {visibleModels.map((model, index) => {
                  const selected = previewAgent === activeAgent && model.id === selectedId;
                  const fav = isFavouriteModel(previewCommand, model.id);
                  return (
                    <div key={model.id} className={`structured-model-row-wrap${selected ? ' selected' : ''}`}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className="structured-model-row"
                        onClick={() => pickAgentModel(previewAgent, model)}
                      >
                        <AgentBrandMark command={previewCommand} name={previewEntry?.name ?? previewAgent} className="structured-model-icon" />
                        <span className="structured-model-label" title={[model.label, model.id, model.description].filter(Boolean).join('\n')}>{modelName(model)}</span>
                        {selected && <span aria-hidden="true">&#10003;</span>}
                        {previewAgent === 'opencode' && <small>{providerName(model.id)}</small>}
                        {index < 9 && <kbd>Ctrl+{index + 1}</kbd>}
                      </button>
                      <button
                        type="button"
                        className={`structured-star-btn${fav ? ' pinned' : ''}`}
                        aria-label={`${fav ? 'Unpin' : 'Pin'} ${model.label}`}
                        title={fav ? 'Unpin model' : 'Pin model'}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleFavouriteModel(previewCommand, model.id);
                        }}
                      >
                        ★
                      </button>
                    </div>
                  );
                })}

                {visibleModels.length < filteredModels.length && (
                  <button type="button" className="structured-show-more" onClick={() => setExpanded(true)}>Show more</button>
                )}
                {previewAgent !== 'claude' && !pinnedOnly && !query.trim() && !previewModels.some(m => m.id === 'default') && (
                  <button
                    type="button"
                    className={`structured-model-row${previewAgent === activeAgent && !activeModel ? ' selected' : ''}`}
                    onClick={() => pickAgentModel(previewAgent, null)}
                  >
                    <span className="structured-model-copy">
                      <span className="structured-model-label">
                        {previewAgent === activeAgent ? 'Agent default' : `Use ${previewEntry?.name ?? previewAgent} default`}
                      </span>
                      <span className="structured-model-hint">Let {previewEntry?.name ?? previewAgent} choose its default model</span>
                    </span>
                  </button>
                )}

                {pinnedOnly && !query.trim() && !filteredModels.length && !!previewModels.length && (
                  <div className="structured-model-status">No pinned models for this agent.</div>
                )}
                {filteredModels.length === 0 && query.trim() && (
                  <div className="terminal-chat-menu-empty">No models match “{query.trim()}”</div>
                )}
                {previewModels.length === 0 && !query.trim() && (
                  <div className="structured-model-status">
                    {previewEntry?.installed === false
                      ? `${previewEntry.name} is not installed.`
                      : loadingAgent === previewAgent
                        ? `Loading ${previewEntry?.name ?? previewAgent}'s models…`
                        : previewAgent === 'claude'
                          ? 'Claude Code has no named models to show. Try refreshing.'
                          : `${previewEntry?.name ?? previewAgent} hasn't reported any models yet. Use refresh, or pick its default.`}
                  </div>
                )}
              </div>
            </div>
              {footerEfforts.length > 0 && (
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

          {previewAgent === activeAgent && toggles.length > 0 && onToggle && (
            <div className="structured-agent-footer">
                <div className="structured-toggle-strip">
                  {toggles.map((toggle) => (
                    <button
                      key={toggle.id}
                      type="button"
                      aria-pressed={toggle.on}
                      className={`structured-toggle-btn${toggle.on ? ' selected' : ''}`}
                      onClick={() => onToggle(toggle.id, !toggle.on)}
                    >
                      {toggle.label}
                    </button>
                  ))}
                </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
