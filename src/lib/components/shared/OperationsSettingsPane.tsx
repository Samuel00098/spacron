import { useEffect, useMemo, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { activeProject, activeProjectId } from '$lib/stores/workspace';
import { workingRootFor } from '$lib/stores/projectWorktrees';
import {
  timeMachineState,
  captureTimeMachineSnapshot,
  deleteTimeMachineSnapshot,
  loadTimeMachine,
  previewTimeMachineRestore,
  restoreTimeMachineSnapshot,
} from '$lib/stores/timeMachine';
import type { SnapshotDiff } from '$lib/services/time-machine';
import {
  projectMapState,
  buildProjectMapNow,
  clearProjectMapExplanation,
  explainProjectMapNow,
  loadProjectMap,
} from '$lib/stores/projectMap';
import { topDependencyHubs } from '$lib/services/project-map';
import {
  savedTests,
  savedTestRunState,
  loadSavedTests,
  saveTestFromRecording,
  deleteSavedTest,
  replaySavedTest,
} from '$lib/stores/savedTests';
import { bugRecorderState } from '$lib/stores/bugRecorder';
import { activePreviewTabId } from '$lib/stores/preview';
import {
  arenaState,
  deleteArenaRun,
  loadArena,
  startArenaRun,
  startExploratoryRun,
} from '$lib/stores/agentArena';
import { useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';
import {
  DEPLOYMENT_PROVIDERS,
  executeDeployment,
  scanDeploymentPlan,
  verifyDeploymentToken,
  type DeployEnvironment,
  type DeploymentOutcome,
  type DeploymentPlan,
  type DeploymentProviderId,
} from '$lib/services/deployment';
import {
  MARKETPLACE_CATALOG,
  fetchNpmRegistryInfo,
  scanMarketplace,
  type MarketplaceScan,
  type NpmRegistryInfo,
} from '$lib/services/marketplace';
import './OperationsSettingsPane.css';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(at: number): string {
  if (!at) return '—';
  return new Date(at).toLocaleString();
}

function TimeMachineSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const tm = useStore(timeMachineState);
  const [label, setLabel] = useState('');
  const [preview, setPreview] = useState<{
    snapshotId: string;
    diff: SnapshotDiff;
    addedSince: string[];
  } | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setPreview(null);
    setNotice('');
    if (projectId) void loadTimeMachine(projectId, rootPath || null);
  }, [projectId, rootPath]);

  async function capture() {
    setNotice('');
    const meta = await captureTimeMachineSnapshot(projectId, rootPath, label.trim() || undefined);
    if (meta) {
      setLabel('');
      setNotice(
        `Captured ${meta.fileCount} files (${formatBytes(meta.totalBytes)})${meta.truncated ? ' — some files were skipped by the size limit.' : '.'}`,
      );
    }
  }

  async function showPreview(snapshotId: string) {
    setNotice('');
    const result = await previewTimeMachineRestore(projectId, rootPath, snapshotId);
    if (result) {
      setPreview({ snapshotId, diff: result.diff, addedSince: result.addedSince });
    }
  }

  async function restore(snapshotId: string, removeAdded: boolean) {
    if (removeAdded) {
      const confirmed = window.confirm(
        'Restore this snapshot and delete every file that was added since it was captured?',
      );
      if (!confirmed) return;
    }
    setNotice('');
    const result = await restoreTimeMachineSnapshot(projectId, rootPath, snapshotId, { removeAdded });
    if (result) {
      setPreview(null);
      setNotice(
        `Restored ${result.written.length} files (${result.unchanged} already matched)${result.deleted.length ? `; removed ${result.deleted.length} added files` : ''}.`,
      );
    }
  }

  async function remove(snapshotId: string) {
    if (!window.confirm('Delete this local Time Machine snapshot?')) return;
    await deleteTimeMachineSnapshot(projectId, snapshotId);
    if (preview?.snapshotId === snapshotId) setPreview(null);
  }

  return (
    <section className="settings-card operations-card" data-settings-section="time-machine">
      <h3>Time Machine</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Local snapshots of project text files, stored app-privately. Snapshots keep up to 20
          versions, 150 files, 256 KB per file and 2 MB total. Nothing is uploaded.
        </p>
        <div className="operations-row">
          <input
            className="operations-input"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Snapshot label (optional)"
            aria-label="Snapshot label"
            maxLength={120}
          />
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!projectId || !rootPath || tm.busy}
            onClick={() => void capture()}
          >
            {tm.busy ? 'Capturing…' : 'Capture snapshot'}
          </button>
        </div>
        {!rootPath && <p className="operations-hint">Open a project to capture snapshots.</p>}
        {tm.error && <p className="operations-error">{tm.error}</p>}
        {notice && <p className="operations-ok">{notice}</p>}
        {tm.snapshots.length === 0 ? (
          <p className="operations-hint">No snapshots yet.</p>
        ) : (
          <ul className="operations-list">
            {tm.snapshots.map((snapshot) => (
              <li key={snapshot.id} className="operations-item">
                <div className="operations-item-head">
                  <strong>{snapshot.label}</strong>
                  <span className="operations-meta">
                    {formatTime(snapshot.createdAt)} · {snapshot.fileCount} files ·{' '}
                    {formatBytes(snapshot.totalBytes)}
                    {snapshot.truncated ? ' · truncated' : ''}
                  </span>
                </div>
                <div className="operations-actions">
                  <button
                    type="button"
                    className="operations-button"
                    onClick={() => void showPreview(snapshot.id)}
                  >
                    Preview restore
                  </button>
                  <button
                    type="button"
                    className="operations-button"
                    disabled={tm.busy}
                    onClick={() => void restore(snapshot.id, false)}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="operations-button is-quiet"
                    onClick={() => void remove(snapshot.id)}
                  >
                    Delete
                  </button>
                </div>
                {preview?.snapshotId === snapshot.id && (
                  <div className="operations-subpanel">
                    <p>
                      Changed: {preview.diff.changed.length} · Deleted since: {preview.diff.removed.length} ·
                      Files added since: {preview.addedSince.length} · Unchanged: {preview.diff.unchanged.length}
                    </p>
                    {preview.diff.changed.length + preview.diff.removed.length === 0 && (
                      <p className="operations-hint">Project files already match this snapshot.</p>
                    )}
                    {preview.diff.changed.length + preview.diff.removed.length > 0 && (
                      <ul className="operations-path-list">
                        {[...preview.diff.changed, ...preview.diff.removed].slice(0, 20).map((entry) => (
                          <li key={entry.path}>
                            {entry.kind === 'changed' ? 'changed' : 'recreate'} — {entry.path}
                          </li>
                        ))}
                      </ul>
                    )}
                    {preview.addedSince.length > 0 && (
                      <p className="operations-hint">
                        Added files are kept unless you use a remove-added restore.
                      </p>
                    )}
                    <button
                      type="button"
                      className="operations-button is-danger"
                      disabled={tm.busy}
                      onClick={() => void restore(snapshot.id, true)}
                    >
                      Restore and remove files added since
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function ProjectMapSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const mapState = useStore(projectMapState);
  const [focusPath, setFocusPath] = useState('');

  useEffect(() => {
    if (projectId) void loadProjectMap(projectId, rootPath || null);
  }, [projectId, rootPath]);

  const map = mapState.map;
  const hubs = useMemo(() => (map ? topDependencyHubs(map, 5) : []), [map]);

  return (
    <section className="settings-card operations-card" data-settings-section="project-map">
      <h3>Project Map</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Local incremental index of source files, imports and manifests. Unchanged files are reused
          between passes. Explanations are deterministic and only generated when you ask.
        </p>
        <div className="operations-row">
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!projectId || !rootPath || mapState.building}
            onClick={() => void buildProjectMapNow(projectId, rootPath)}
          >
            {mapState.building ? 'Indexing…' : map ? 'Refresh index' : 'Build index'}
          </button>
          <span className="operations-meta">
            {map
              ? `${map.stats.fileCount} files · ${map.stats.parsedFiles} parsed · ${map.stats.reusedFiles} reused · ${map.stats.skippedLargeFiles} skipped (large)`
              : projectId
                ? 'No index saved for this project yet.'
                : 'Open a project to build a map.'}
          </span>
        </div>
        {mapState.error && <p className="operations-error">{mapState.error}</p>}
        {map && (
          <>
            <div className="operations-summary-grid">
              {Object.entries(map.stats.languages)
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([language, count]) => (
                  <div key={language} className="operations-stat">
                    <strong>{count}</strong>
                    <span>{language}</span>
                  </div>
                ))}
            </div>
            {map.manifests.length > 0 && (
              <p className="operations-meta">
                Manifests:{' '}
                {map.manifests
                  .map((manifest) => `${manifest.path} (${manifest.dependencies.length} deps)`)
                  .join(' · ')}
              </p>
            )}
            {hubs.length > 0 && (
              <p className="operations-meta">
                Most imported files: {hubs.map((hub) => `${hub.path} (${hub.dependents})`).join(', ')}
              </p>
            )}
            {map.externalPackages.length > 0 && (
              <div className="operations-row operations-wrap">
                {map.externalPackages.slice(0, 24).map((pkg) => (
                  <span key={pkg} className="operations-chip">
                    {pkg}
                  </span>
                ))}
                {map.externalPackages.length > 24 && (
                  <span className="operations-meta">+{map.externalPackages.length - 24} more</span>
                )}
              </div>
            )}
            <div className="operations-row">
              <input
                className="operations-input"
                value={focusPath}
                onChange={(event) => setFocusPath(event.target.value)}
                placeholder="Focus a file path (optional)"
                aria-label="Focus file path"
              />
              <button
                type="button"
                className="operations-button"
                onClick={() => explainProjectMapNow(focusPath.trim() || null)}
              >
                Explain map
              </button>
              {mapState.explanation !== null && (
                <button
                  type="button"
                  className="operations-button is-quiet"
                  onClick={() => clearProjectMapExplanation()}
                >
                  Hide explanation
                </button>
              )}
            </div>
            {mapState.explanation !== null && (
              <pre className="operations-pre">{mapState.explanation}</pre>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function SavedTestsSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const allTests = useStore(savedTests);
  const runState = useStore(savedTestRunState);
  const recorder = useStore(bugRecorderState);
  const activeTabId = useStore(activePreviewTabId);
  const tests = allTests[projectId] ?? [];
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setError('');
    setNotice('');
    if (projectId) void loadSavedTests(projectId, rootPath || null);
  }, [projectId, rootPath]);

  const canSaveRecording =
    Boolean(projectId) &&
    recorder.snapshot?.phase === 'stopped' &&
    (recorder.snapshot?.steps.length ?? 0) > 0;

  async function saveCurrent() {
    setError('');
    setNotice('');
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Give the test a name first.');
      return;
    }
    const assertion = recorder.assertionValue.trim()
      ? { kind: recorder.assertionKind, value: recorder.assertionValue.trim() }
      : null;
    const result = await saveTestFromRecording(
      projectId,
      rootPath || null,
      trimmed,
      recorder.snapshot,
      assertion,
    );
    if (result.test) {
      setName('');
      setNotice(`Saved "${result.test.name}" with ${result.test.steps.length} steps.`);
    } else {
      setError(result.error ?? 'Could not save the test.');
    }
  }

  async function replay(testId: string) {
    setError('');
    setNotice('');
    const result = await replaySavedTest(projectId, rootPath || null, testId, activeTabId);
    if (result.ok) {
      setNotice('Replay passed.');
    } else if (result.error) {
      setError(result.error);
    }
  }

  async function remove(testId: string) {
    if (!window.confirm('Delete this saved test?')) return;
    await deleteSavedTest(projectId, testId, rootPath || null);
  }

  const activeRun = runState.projectId === projectId ? runState : null;

  return (
    <section className="settings-card operations-card" data-settings-section="saved-tests">
      <h3>Saved Tests</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Replay a local recording on the active preview tab with one button press. Replay runs
          locally and makes no model calls.
        </p>
        <div className="operations-row">
          <input
            className="operations-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Test name"
            aria-label="Saved test name"
            maxLength={120}
          />
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!canSaveRecording}
            onClick={() => void saveCurrent()}
          >
            Save current recording
          </button>
        </div>
        {!canSaveRecording && (
          <p className="operations-hint">
            Stop a bug recording in the preview panel to save its localhost steps here.
          </p>
        )}
        {error && <p className="operations-error">{error}</p>}
        {notice && <p className="operations-ok">{notice}</p>}
        {tests.length === 0 ? (
          <p className="operations-hint">No saved tests yet.</p>
        ) : (
          <ul className="operations-list">
            {tests.map((test) => (
              <li key={test.id} className="operations-item">
                <div className="operations-item-head">
                  <strong>{test.name}</strong>
                  <span className="operations-meta">
                    {test.steps.length} steps · {test.startUrl}
                    {test.lastRun
                      ? ` · last run ${test.lastRun.ok ? 'passed' : 'failed'} ${formatTime(test.lastRun.at)}`
                      : ''}
                  </span>
                </div>
                <div className="operations-actions">
                  <button
                    type="button"
                    className="operations-button"
                    disabled={!activeTabId || Boolean(activeRun?.running)}
                    onClick={() => void replay(test.id)}
                  >
                    Replay on active tab
                  </button>
                  <button
                    type="button"
                    className="operations-button is-quiet"
                    onClick={() => void remove(test.id)}
                  >
                    Delete
                  </button>
                </div>
                {activeRun && activeRun.testId === test.id && activeRun.result && (
                  <div className="operations-subpanel">
                    <p>
                      {activeRun.result.ok ? 'Passed' : 'Failed'} — {activeRun.result.steps.length}/
                      {test.steps.length} steps
                      {activeRun.result.error ? ` · ${activeRun.result.error}` : ''}
                    </p>
                    {activeRun.result.assertion && (
                      <p className="operations-meta">
                        Assertion ({activeRun.result.assertion.kind}):{' '}
                        {activeRun.result.assertion.passed ? 'passed' : 'failed'} — expected
                        “{activeRun.result.assertion.value}”, saw “{activeRun.result.assertion.actual}”
                      </p>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function ArenaSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const arena = useStore(arenaState);
  const catalog = useStructuredAgentCatalog();
  const [task, setTask] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setMessage('');
    setError('');
    if (projectId) void loadArena(projectId, rootPath || null);
  }, [projectId, rootPath]);

  const chosen = useMemo(
    () =>
      catalog
        .filter((entry) => selected[entry.command])
        .map((entry) => ({ command: entry.command, name: entry.name })),
    [catalog, selected],
  );

  function toggle(command: string) {
    setSelected((current) => ({ ...current, [command]: !current[command] }));
  }

  async function runArena() {
    setError('');
    setMessage('');
    const result = await startArenaRun(projectId, rootPath || null, {
      task,
      agents: chosen,
      confirmed,
    });
    if (result.run) {
      setMessage(`Started ${result.run.competitors.length} agents in separate worktrees.`);
      setConfirmed(false);
    } else {
      setError(result.error ?? 'Could not start the arena run.');
    }
  }

  async function runExploratory() {
    setError('');
    setMessage('');
    const result = await startExploratoryRun(projectId, rootPath || null, {
      task,
      agent: chosen.length === 1 ? chosen[0] : null,
      confirmed,
    });
    if (result.run) {
      setMessage('Started one exploratory run in its own worktree.');
      setConfirmed(false);
    } else {
      setError(result.error ?? 'Could not start the exploratory run.');
    }
  }

  return (
    <section className="settings-card operations-card" data-settings-section="agent-arena">
      <h3>Agent Arena &amp; Exploratory Runs</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Choose the task and every competing agent explicitly. Each selected agent starts in its
          own git worktree. Nothing runs in the background, and exploratory runs may use paid model
          usage.
        </p>
        <textarea
          className="operations-textarea"
          value={task}
          onChange={(event) => setTask(event.target.value)}
          placeholder="What should the agents work on?"
          aria-label="Arena task"
          rows={3}
        />
        <div className="operations-agent-grid">
          {catalog.map((entry) => (
            <label key={entry.command} className="operations-check">
              <input
                type="checkbox"
                checked={Boolean(selected[entry.command])}
                onChange={() => toggle(entry.command)}
              />
              <span>
                {entry.name}
                {!entry.installed ? ' (not detected)' : ''}
              </span>
            </label>
          ))}
        </div>
        {chosen.length > 0 && (
          <p className="operations-meta">Selected: {chosen.map((agent) => agent.name).join(', ')}</p>
        )}
        <label className="operations-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>I understand selected agents will run and may use paid model usage.</span>
        </label>
        <div className="operations-actions">
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!projectId || arena.launching || !confirmed || chosen.length < 2 || !task.trim()}
            onClick={() => void runArena()}
          >
            {arena.launching ? 'Starting…' : 'Start arena with selected agents'}
          </button>
          <button
            type="button"
            className="operations-button"
            disabled={!projectId || arena.launching || !confirmed || chosen.length !== 1 || !task.trim()}
            onClick={() => void runExploratory()}
          >
            Run exploratory test (paid usage)
          </button>
        </div>
        {error && <p className="operations-error">{error}</p>}
        {message && <p className="operations-ok">{message}</p>}
        {arena.error && <p className="operations-error">{arena.error}</p>}
        {arena.runs.length === 0 ? (
          <p className="operations-hint">No Arena or exploratory runs yet.</p>
        ) : (
          <ul className="operations-list">
            {arena.runs.map((run) => (
              <li key={run.id} className="operations-item">
                <div className="operations-item-head">
                  <strong>{run.mode === 'arena' ? 'Arena' : 'Exploratory'}: {run.task}</strong>
                  <span className="operations-meta">{formatTime(run.createdAt)}</span>
                </div>
                <ul className="operations-path-list">
                  {run.competitors.map((competitor) => (
                    <li key={`${run.id}-${competitor.command}`}>
                      {competitor.name} — {competitor.sessionId != null ? `session #${competitor.sessionId}` : 'not started'}
                      {competitor.branch ? ` · ${competitor.branch}` : ''}
                      {competitor.error ? ` · ${competitor.error}` : ''}
                    </li>
                  ))}
                </ul>
                <div className="operations-actions">
                  <button
                    type="button"
                    className="operations-button is-quiet"
                    onClick={() => void deleteArenaRun(projectId, run.id, rootPath || null)}
                  >
                    Remove from history
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function DeploymentSection({ rootPath }: { rootPath: string }) {
  const [plan, setPlan] = useState<DeploymentPlan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [provider, setProvider] = useState<DeploymentProviderId>('vercel');
  const [environment, setEnvironment] = useState<DeployEnvironment>('preview');
  const [hookUrl, setHookUrl] = useState('');
  const [token, setToken] = useState('');
  const [siteId, setSiteId] = useState('');
  const [ref, setRef] = useState('');
  const [confirmedProduction, setConfirmedProduction] = useState(false);
  const [busy, setBusy] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState('');
  const [outcome, setOutcome] = useState<DeploymentOutcome | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setPlan(null);
    setOutcome(null);
    setError('');
    setVerifyMessage('');
    setConfirmedProduction(false);
  }, [rootPath]);

  async function scan() {
    setError('');
    setOutcome(null);
    setScanning(true);
    try {
      const next = await scanDeploymentPlan(rootPath);
      setPlan(next);
      setProvider(next.detected[0]?.provider.id ?? 'vercel');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setScanning(false);
    }
  }

  async function verify() {
    setVerifyMessage('');
    const result = await verifyDeploymentToken(provider, token);
    setVerifyMessage(
      result.ok
        ? `Token accepted (HTTP ${result.status ?? 200}).`
        : result.error ?? 'Token could not be verified.',
    );
  }

  async function deploy() {
    setError('');
    setOutcome(null);
    setBusy(true);
    try {
      const result = await executeDeployment({
        provider,
        environment,
        confirmedProduction: environment === 'production' ? confirmedProduction : false,
        token,
        siteId,
        deployHookUrl: hookUrl,
        ref,
      });
      setOutcome(result);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const def = DEPLOYMENT_PROVIDERS.find((item) => item.id === provider) ?? null;
  const needsProductionConfirm = environment === 'production';
  const canDeploy =
    Boolean(rootPath) &&
    !busy &&
    Boolean(hookUrl.trim() || (token.trim() && siteId.trim())) &&
    (!needsProductionConfirm || confirmedProduction);

  return (
    <section className="settings-card operations-card" data-settings-section="deployment-center">
      <h3>Deployment Center</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Scans project manifests locally to suggest deployment providers and build commands. No
          network request is sent until you press a deployment or verification button.
        </p>
        <div className="operations-row">
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!rootPath || scanning}
            onClick={() => void scan()}
          >
            {scanning ? 'Scanning…' : 'Scan deployment setup'}
          </button>
          {!rootPath && <span className="operations-meta">Open a project first.</span>}
        </div>
        {error && <p className="operations-error">{error}</p>}
        {plan && (
          <>
            <p className="operations-meta">{plan.summary}</p>
            {plan.warnings.length > 0 && (
              <ul className="operations-path-list">
                {plan.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
            {plan.detected.length > 0 && (
              <div className="operations-row operations-wrap">
                {plan.detected.map((item) => (
                  <span key={item.provider.id} className="operations-chip">
                    {item.provider.name}: {item.manifests.join(', ')}
                  </span>
                ))}
              </div>
            )}
            <div className="operations-form-grid">
              <label className="operations-field">
                <span>Provider</span>
                <select
                  className="operations-input"
                  value={provider}
                  onChange={(event) => setProvider(event.target.value as DeploymentProviderId)}
                >
                  {DEPLOYMENT_PROVIDERS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="operations-field">
                <span>Environment</span>
                <select
                  className="operations-input"
                  value={environment}
                  onChange={(event) => {
                    setEnvironment(event.target.value as DeployEnvironment);
                    setConfirmedProduction(false);
                  }}
                >
                  <option value="preview">Preview</option>
                  <option value="production">Production</option>
                </select>
              </label>
              <label className="operations-field is-wide">
                <span>Deploy Hook URL (https)</span>
                <input
                  className="operations-input"
                  value={hookUrl}
                  onChange={(event) => setHookUrl(event.target.value)}
                  placeholder="https://…"
                  autoComplete="off"
                />
              </label>
              <label className="operations-field">
                <span>Provider token (not saved)</span>
                <input
                  className="operations-input"
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <label className="operations-field">
                <span>Site / project ID (Netlify)</span>
                <input
                  className="operations-input"
                  value={siteId}
                  onChange={(event) => setSiteId(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <label className="operations-field">
                <span>Git ref (optional)</span>
                <input
                  className="operations-input"
                  value={ref}
                  onChange={(event) => setRef(event.target.value)}
                  autoComplete="off"
                />
              </label>
            </div>
            {def && <p className="operations-hint">{def.notes}</p>}
            {needsProductionConfirm && (
              <label className="operations-check">
                <input
                  type="checkbox"
                  checked={confirmedProduction}
                  onChange={(event) => setConfirmedProduction(event.target.checked)}
                />
                <span>I confirm this will trigger a production deployment.</span>
              </label>
            )}
            <div className="operations-actions">
              <button
                type="button"
                className="operations-button is-primary"
                disabled={!canDeploy}
                onClick={() => void deploy()}
              >
                {busy ? 'Sending…' : `Deploy to ${environment}`}
              </button>
              <button
                type="button"
                className="operations-button"
                disabled={!token.trim() || !def?.verifyUrl}
                onClick={() => void verify()}
              >
                Verify token
              </button>
              {def && (
                <span className="operations-meta">
                  <a href={def.docsUrl} target="_blank" rel="noreferrer">
                    Provider docs
                  </a>
                </span>
              )}
            </div>
            {verifyMessage && <p className="operations-meta">{verifyMessage}</p>}
            {outcome && (
              <div className="operations-subpanel">
                <p className={outcome.ok ? 'operations-ok' : 'operations-error'}>
                  {outcome.ok ? 'Deployment request accepted' : 'Deployment request failed'}
                  {outcome.status ? ` (HTTP ${outcome.status})` : ''}
                  {outcome.error ? ` — ${outcome.error}` : ''}
                </p>
                {outcome.request && (
                  <p className="operations-meta">
                    Request: {outcome.request.method} {outcome.request.url}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function MarketplaceSection({ rootPath }: { rootPath: string }) {
  const [scan, setScan] = useState<MarketplaceScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [registry, setRegistry] = useState<Record<string, { loading: boolean; info?: NpmRegistryInfo; error?: string }>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    setScan(null);
    setRegistry({});
    setError('');
  }, [rootPath]);

  async function runScan() {
    setError('');
    setScanning(true);
    try {
      setScan(await scanMarketplace(rootPath));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setScanning(false);
    }
  }

  async function checkRegistry(itemId: string, packageName: string) {
    setRegistry((current) => ({ ...current, [itemId]: { loading: true } }));
    const result = await fetchNpmRegistryInfo(packageName);
    setRegistry((current) => ({
      ...current,
      [itemId]: result.ok && result.info
        ? { loading: false, info: result.info }
        : { loading: false, error: result.error ?? 'Lookup failed.' },
    }));
  }

  return (
    <section className="settings-card operations-card" data-settings-section="integrations-marketplace">
      <h3>Integrations Marketplace</h3>
      <div className="settings-card-body operations-body">
        <p className="operations-hint">
          Curated local catalog matched against your project manifests. Loading and matching are
          offline; a package registry lookup only runs when you press “Check npm”.
        </p>
        <div className="operations-row">
          <button
            type="button"
            className="operations-button is-primary"
            disabled={!rootPath || scanning}
            onClick={() => void runScan()}
          >
            {scanning ? 'Scanning…' : 'Scan project integrations'}
          </button>
          {!rootPath && <span className="operations-meta">Open a project first.</span>}
        </div>
        {error && <p className="operations-error">{error}</p>}
        {scan && (
          <>
            <p className="operations-meta">
              {Object.values(scan.installed).filter((state) => state.installed).length} of{' '}
              {MARKETPLACE_CATALOG.length} catalog integrations detected · {scan.dependencies.length}{' '}
              dependencies read from manifests.
            </p>
            <ul className="operations-list">
              {MARKETPLACE_CATALOG.map((item) => {
                const state = scan.installed[item.id] ?? { installed: false, via: [] };
                const npm = registry[item.id];
                return (
                  <li key={item.id} className="operations-item">
                    <div className="operations-item-head">
                      <strong>{item.name}</strong>
                      <span className={`operations-badge ${state.installed ? 'is-on' : ''}`}>
                        {state.installed ? 'Detected' : 'Not detected'}
                      </span>
                    </div>
                    <p className="operations-meta">
                      {item.category} · {item.description}
                    </p>
                    {state.installed && (
                      <p className="operations-meta">Detected via: {state.via.join(', ')}</p>
                    )}
                    <p className="operations-hint">{item.installHint}</p>
                    <div className="operations-actions">
                      {item.packageName && (
                        <button
                          type="button"
                          className="operations-button"
                          disabled={Boolean(npm?.loading)}
                          onClick={() => void checkRegistry(item.id, item.packageName!)}
                        >
                          {npm?.loading ? 'Checking…' : `Check npm ${item.packageName}`}
                        </button>
                      )}
                      <a
                        className="operations-button is-quiet"
                        href={item.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Docs
                      </a>
                    </div>
                    {npm?.info && (
                      <p className="operations-meta">
                        npm latest: {npm.info.version}
                        {npm.info.deprecated ? ' (deprecated)' : ''}
                        {npm.info.description ? ` — ${npm.info.description}` : ''}
                      </p>
                    )}
                    {npm?.error && <p className="operations-error">{npm.error}</p>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

export default function OperationsSettingsPane() {
  const project = useStore(activeProject);
  const projectId = useStore(activeProjectId) ?? project?.id ?? '';
  const rootPath = workingRootFor(projectId, project?.root_path ?? null) ?? project?.root_path ?? '';

  return (
    <div className="operations-pane">
      <TimeMachineSection projectId={projectId} rootPath={rootPath} />
      <ProjectMapSection projectId={projectId} rootPath={rootPath} />
      <SavedTestsSection projectId={projectId} rootPath={rootPath} />
      <ArenaSection projectId={projectId} rootPath={rootPath} />
      <DeploymentSection rootPath={rootPath} />
      <MarketplaceSection rootPath={rootPath} />
    </div>
  );
}
