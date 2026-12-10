import { Button } from '$lib/components/ui/button';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useStore } from '$lib/react/useStore';
import { useModalFocus } from '$lib/react/useModalFocus';
import {
  agentPlacementRequest,
  resolveAgentPlacement,
  type AgentLaunchChoice,
  initialLaunchChoice,
  type AgentPlacement,
} from '$lib/stores/agentPlacement';
import { loadLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import type { ChatReasoningEffort } from '$lib/types/chat';
import AgentLaunchConfigFields from './AgentLaunchConfigFields';

import './AgentPlacementModal.css';

function WorktreeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="6" r="3" />
      <circle cx="18" cy="18" r="3" />
      <path d="M6 9v6a3 3 0 0 0 3 3h6" />
    </svg>
  );
}

function MainRepoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

const OPTIONS: Array<{
  value: AgentPlacement;
  label: string;
  short: string;
  detail: string;
  icon: () => ReactElement;
}> = [
  {
    value: 'worktree',
    label: 'Isolated worktree',
    short: 'Isolated',
    detail:
      'Its own branch off HEAD, in a separate folder. Safe for parallel agents, but its edits will not show up in your main checkout until you merge them.',
    icon: WorktreeIcon,
  },
  {
    value: 'main',
    label: 'Main repo',
    short: 'Main repo',
    detail:
      'Runs directly in the project root on your current branch. You see every edit immediately, and git tag and push work, but concurrent agents can collide.',
    icon: MainRepoIcon,
  },
];

/**
 * Blocking "where should this run?" step shown before ANY agent is spawned —
 * from the spawn modal and from an orchestrator dispatch alike.
 *
 * Placement is per agent, not per batch: spawning three agents can mean one in
 * the main repo and two isolated. One agent gets the roomy two-card layout that
 * explains the trade-off; several get a compact row each, plus "set all"
 * shortcuts for the common case where they all go the same way.
 *
 * See `$lib/stores/agentPlacement` for why this is a dialog and not a setting.
 */
export default function AgentPlacementModal() {
  const request = useStore(agentPlacementRequest);
  const inlineChatRequest = request?.source === 'orchestrator' && Boolean(request.projectId && request.threadId);
  const [choices, setChoices] = useState<AgentLaunchChoice[]>([]);
  const [modelsByCommand, setModelsByCommand] = useState<Record<string, AgentProviderModel[]>>({});
  const [loadingCommands, setLoadingCommands] = useState<Set<string>>(new Set());
  const cardRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);

  // Register as a modal too: it layers over AgentSpawnModal, and while it is up
  // the app's shortcuts must stand down (the card owns Enter/Escape/arrows).
  //
  // Gated on `request`, because this host is mounted for the app's whole
  // lifetime and renders `null` until a placement is asked for — an ungated
  // registration here pinned `isModalOpen()` to true from startup and killed
  // every global shortcut in the app.
  useModalFocus(backdropRef, undefined, Boolean(request) && !inlineChatRequest);

  // Reseed (and refocus) whenever a new request reaches the head of the queue.
  useEffect(() => {
    if (!request) return;
    setChoices(request.agents.map((_agent, index) => initialLaunchChoice(request, index)));
    let cancelled = false;
    const commands = [...new Set(request.commands ?? request.agents)];
    setLoadingCommands(new Set(commands));
    void Promise.all(commands.map(async (command) => {
      try {
        const models = await loadLiveAgentProviderModels(command);
        if (!cancelled && models.length) {
          setModelsByCommand((current) => ({ ...current, [command]: models }));
        }
      } catch (error) {
        console.warn(`Could not load ${command} local models:`, error);
      } finally {
        if (!cancelled) {
          setLoadingCommands((current) => {
            const next = new Set(current);
            next.delete(command);
            return next;
          });
        }
      }
    }));
    cardRef.current?.focus();
    return () => { cancelled = true; };
  }, [request?.id]);

  if (!request || inlineChatRequest) return null;

  // The seeding effect runs a tick after the request lands, so fall back to the
  // suggestion rather than rendering a row with no selection.
  const launchChoices = request.agents.map((_agent, i) => choices[i] ?? initialLaunchChoice(request, i));
  const placements = launchChoices.map((choice) => choice.placement);
  const isMulti = request.agents.length > 1;

  const confirm = () => resolveAgentPlacement(request.id, launchChoices);
  const cancel = () => resolveAgentPlacement(request.id, null);

  const setAt = (index: number, value: AgentPlacement) =>
    setChoices(launchChoices.map((current, i) => (i === index ? { ...current, placement: value } : current)));
  const setAll = (value: AgentPlacement) => setChoices(launchChoices.map((choice) => ({ ...choice, placement: value })));
  const setModel = (index: number, model: string | null) =>
    setChoices(launchChoices.map((choice, i) => (i === index ? { ...choice, model } : choice)));
  const setReasoning = (index: number, reasoningEffort: ChatReasoningEffort) =>
    setChoices(launchChoices.map((choice, i) => (i === index ? { ...choice, reasoningEffort } : choice)));
  const commandFor = (index: number) => request.commands?.[index] ?? request.agents[index] ?? '';
  const modelsFor = (index: number) => modelsByCommand[commandFor(index)] ?? [];

  const isolatedCount = placements.filter((p) => p === 'worktree').length;
  const mainCount = placements.length - isolatedCount;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      confirm();
    } else if (!isMulti && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      // Only meaningful for the single-agent card layout; with several agents
      // the arrows belong to whichever row has focus.
      e.preventDefault();
      setAll(placements[0] === 'worktree' ? 'main' : 'worktree');
    }
  }

  function confirmLabel() {
    if (!isMulti) return placements[0] === 'main' ? 'Start in main repo' : 'Start in worktree';
    if (!mainCount) return `Start ${placements.length} isolated`;
    if (!isolatedCount) return `Start ${placements.length} in main repo`;
    return `Start ${placements.length} agents`;
  }

  return (
    <div
      className="apm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Configure local CLI agent launch"
      ref={backdropRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
    >
      <div className="apm-card" ref={cardRef} tabIndex={-1} onKeyDown={handleKeyDown}>
        <header className="apm-header">
          <span className="apm-badge" aria-hidden="true">
            <WorktreeIcon />
          </span>
          <div className="apm-header-text">
            <span className="apm-title">
              {isMulti ? 'Configure each agent launch' : 'Configure this agent launch'}
            </span>
            <span className="apm-subtitle">
              {isMulti
                ? `${request.agents.length} agents · location, local CLI model, and reasoning`
                : `${request.agents[0] ?? 'Agent'} · location, local CLI model, and reasoning`}
            </span>
          </div>
        </header>

        {isMulti ? (
          <>
            <div className="apm-setall">
              <span className="apm-setall-label">Set all</span>
              {OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="apm-setall-btn"
                  onClick={() => setAll(option.value)}
                >
                  {option.short}
                </button>
              ))}
            </div>

            <ul className="apm-agent-list">
              {request.agents.map((agent, index) => (
                <li className="apm-agent-row" key={`${agent}-${index}`}>
                  <span className="apm-agent-icon" aria-hidden="true">
                    {placements[index] === 'main' ? <MainRepoIcon /> : <WorktreeIcon />}
                  </span>
                  <div className="apm-agent-main">
                    <span className="apm-agent-name" title={agent}>
                      {agent}
                    </span>
                    <span
                      className="apm-segmented"
                      role="radiogroup"
                      aria-label={`Where ${agent} runs`}
                    >
                      {OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={placements[index] === option.value}
                          className={`apm-segment${placements[index] === option.value ? ' active' : ''}`}
                          onClick={() => setAt(index, option.value)}
                        >
                          {option.short}
                        </button>
                      ))}
                    </span>
                  </div>
                  <AgentLaunchConfigFields
                    className="apm-agent-config"
                    command={commandFor(index)}
                    models={modelsFor(index)}
                    loading={loadingCommands.has(commandFor(index))}
                    model={launchChoices[index].model ?? null}
                    reasoningEffort={launchChoices[index].reasoningEffort ?? 'default'}
                    onModelChange={(model) => setModel(index, model)}
                    onReasoningChange={(effort) => setReasoning(index, effort)}
                    boundarySelector=".apm-card"
                  />
                </li>
              ))}
            </ul>

            <dl className="apm-legend">
              {OPTIONS.map((option) => (
                <div className="apm-legend-item" key={option.value}>
                  <dt>{option.label}</dt>
                  <dd>{option.detail}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <>
            <div className="apm-options" role="radiogroup" aria-label="Agent working directory">
            {OPTIONS.map((option) => {
              const Icon = option.icon;
              const selected = placements[0] === option.value;
              const suggested = request.suggested === option.value && !!request.suggestionReason;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`apm-option${selected ? ' selected' : ''}`}
                  onClick={() => setAt(0, option.value)}
                  onDoubleClick={confirm}
                >
                  <span className="apm-option-icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <span className="apm-option-text">
                    <span className="apm-option-label">
                      {option.label}
                      {suggested && <span className="apm-option-tag">Suggested</span>}
                    </span>
                    <span className="apm-option-detail">{option.detail}</span>
                  </span>
                  <span className="apm-radio" aria-hidden="true" />
                </button>
              );
            })}
            </div>
            <AgentLaunchConfigFields
              command={commandFor(0)}
              models={modelsFor(0)}
              loading={loadingCommands.has(commandFor(0))}
              model={launchChoices[0]?.model ?? null}
              reasoningEffort={launchChoices[0]?.reasoningEffort ?? 'default'}
              onModelChange={(model) => setModel(0, model)}
              onReasoningChange={(effort) => setReasoning(0, effort)}
              boundarySelector=".apm-card"
            />
          </>
        )}

        {request.suggestionReason && <p className="apm-reason">{request.suggestionReason}</p>}

        <footer className="apm-footer">
          <span className="apm-hint">
            {isMulti ? (
              <>
                {isolatedCount} isolated · {mainCount} in main repo
              </>
            ) : (
              <>
                <kbd>↑</kbd>
                <kbd>↓</kbd>
                to switch · <kbd>Enter</kbd> to start
              </>
            )}
          </span>
          <div className="apm-actions" data-slot="dialog-actions">
            <Button type="button" variant="secondary" onClick={cancel}>
              Cancel
            </Button>
            <Button type="button" onClick={confirm}>
              {confirmLabel()}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
