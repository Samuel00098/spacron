import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStore } from '$lib/react/useStore';
import Dropdown, { type DropdownOption } from '$lib/components/shared/Dropdown.tsx';
import { activeProject, activeProjectId, projects as projectsStore } from '$lib/stores/workspace';
import { allProjectSettings, projectConfigFor } from '$lib/stores/projectSettings';
import { normalizeProjectPath } from '$lib/utils/paths';
import type { Project } from '$lib/types/workspace';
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
} from '$lib/stores/agentArena';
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

const SETTINGS_BOUNDARY = '.settings-modal';

const SECTION_NAV = [
  { id: 'time-machine', label: 'Time Machine' },
  { id: 'project-map', label: 'Project Map' },
  { id: 'saved-tests', label: 'Saved Tests' },
  { id: 'agent-arena', label: 'Agent Arena' },
  { id: 'deployment-center', label: 'Deployment' },
  { id: 'integrations-marketplace', label: 'Marketplace' },
] as const;

const ENVIRONMENT_OPTIONS: DropdownOption[] = [
  { value: 'preview', label: 'Preview', sublabel: 'Staging or branch preview deployment' },
  { value: 'production', label: 'Production', sublabel: 'Requires explicit confirmation' },
];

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

function SectionIcon({ path }: { path: string }) {
  return (
    <svg
      className="operations-section-icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function SectionShell({
  sectionId,
  title,
  description,
  iconPath,
  status,
  statusTone = 'neutral',
  children,
}: {
  sectionId: string;
  title: string;
  description: string;
  iconPath: string;
  status?: string;
  statusTone?: 'neutral' | 'ok';
  children: ReactNode;
}) {
  return (
    <section className="settings-card operations-card" data-settings-section={sectionId}>
      <div className="settings-card-header operations-card-header">
        <div className="operations-card-title-row">
          <div className="operations-card-title-group">
            <SectionIcon path={iconPath} />
            <h3>{title}</h3>
          </div>
          {status && (
            <span className={`operations-status-pill${statusTone === 'ok' ? ' is-ok' : ''}`}>
              {status}
            </span>
          )}
        </div>
        <p className="settings-card-subtitle operations-card-subtitle">{description}</p>
      </div>
      <div className="settings-card-body operations-body">{children}</div>
    </section>
  );
}

function TimeMachineSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const tm = useStore(timeMachineState);
  const snapshots = tm.projectId === projectId ? tm.snapshots : [];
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
    <SectionShell
      sectionId="time-machine"
      title="Time Machine"
      description="Local snapshots of project text files, stored app-privately. Keeps up to 20 versions, 150 files, 256 KB per file and 2 MB total. Nothing is uploaded."
      iconPath="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2"
      status={snapshots.length > 0 ? `${snapshots.length} / 20 saved` : 'Empty'}
      statusTone={snapshots.length > 0 ? 'ok' : 'neutral'}
    >
      <div className="operations-band">
        <div className="operations-row">
          <input
            className="operations-input"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Snapshot label (optional)"
            aria-label="Snapshot label"
            maxLength={120}
            disabled={!projectId || !rootPath || tm.busy}
          />
          <button
            type="button"
            className="settings-primary operations-btn"
            disabled={!projectId || !rootPath || tm.busy}
            onClick={() => void capture()}
          >
            {tm.busy ? 'Capturing…' : 'Capture snapshot'}
          </button>
        </div>
        {!rootPath && (
          <p className="operations-inline-note">Open a project to capture snapshots.</p>
        )}
        {tm.error && <p className="operations-callout is-error">{tm.error}</p>}
        {notice && <p className="operations-callout is-ok">{notice}</p>}
      </div>

      {snapshots.length === 0 ? (
        <div className="operations-empty">No snapshots yet.</div>
      ) : (
        <ul className="operations-list">
          {snapshots.map((snapshot) => (
            <li key={snapshot.id} className="operations-item">
              <div className="operations-item-main">
                <div className="operations-item-copy">
                  <strong className="operations-item-title">{snapshot.label}</strong>
                  <span className="operations-meta">
                    {formatTime(snapshot.createdAt)} · {snapshot.fileCount} files ·{' '}
                    {formatBytes(snapshot.totalBytes)}
                    {snapshot.truncated ? ' · truncated' : ''}
                  </span>
                </div>
                <div className="operations-actions">
                  <button
                    type="button"
                    className="settings-secondary operations-btn is-sm"
                    onClick={() => void showPreview(snapshot.id)}
                  >
                    Preview restore
                  </button>
                  <button
                    type="button"
                    className="settings-secondary operations-btn is-sm"
                    disabled={tm.busy}
                    onClick={() => void restore(snapshot.id, false)}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="settings-secondary operations-btn is-sm is-quiet"
                    onClick={() => void remove(snapshot.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {preview?.snapshotId === snapshot.id && (
                <div className="operations-subpanel">
                  <p className="operations-subpanel-summary">
                    Changed: {preview.diff.changed.length} · Deleted since: {preview.diff.removed.length} ·
                    Files added since: {preview.addedSince.length} · Unchanged: {preview.diff.unchanged.length}
                  </p>
                  {preview.diff.changed.length + preview.diff.removed.length === 0 && (
                    <p className="operations-inline-note">Project files already match this snapshot.</p>
                  )}
                  {preview.diff.changed.length + preview.diff.removed.length > 0 && (
                    <ul className="operations-path-list">
                      {[...preview.diff.changed, ...preview.diff.removed].slice(0, 20).map((entry) => (
                        <li key={entry.path}>
                          <span className="operations-diff-kind">
                            {entry.kind === 'changed' ? 'changed' : 'recreate'}
                          </span>
                          <code>{entry.path}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                  {preview.addedSince.length > 0 && (
                    <p className="operations-inline-note">
                      Added files are kept unless you use a remove-added restore.
                    </p>
                  )}
                  <div className="operations-actions">
                    <button
                      type="button"
                      className="settings-danger operations-btn is-sm"
                      disabled={tm.busy}
                      onClick={() => void restore(snapshot.id, true)}
                    >
                      Restore and remove files added since
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </SectionShell>
  );
}

function ProjectMapSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const mapState = useStore(projectMapState);
  const [focusPath, setFocusPath] = useState('');

  useEffect(() => {
    if (projectId) void loadProjectMap(projectId, rootPath || null);
  }, [projectId, rootPath]);

  const map = mapState.projectId === projectId ? mapState.map : null;
  const explanation = mapState.projectId === projectId ? mapState.explanation : null;
  const hubs = useMemo(() => (map ? topDependencyHubs(map, 5) : []), [map]);

  return (
    <SectionShell
      sectionId="project-map"
      title="Project Map"
      description="Local incremental index of source files, imports and manifests. Unchanged files are reused between passes. Explanations are deterministic and only generated when you ask."
      iconPath="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6zm6-3v15m6-12v15"
      status={map ? `${map.stats.fileCount} files indexed` : 'Not indexed'}
      statusTone={map ? 'ok' : 'neutral'}
    >
      <div className="operations-band">
        <div className="operations-row operations-wrap">
          <button
            type="button"
            className="settings-primary operations-btn"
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
        {mapState.error && <p className="operations-callout is-error">{mapState.error}</p>}
      </div>

      {map && (
        <div className="operations-band operations-band-divided">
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

          {(map.manifests.length > 0 || hubs.length > 0) && (
            <div className="operations-kv-list">
              {map.manifests.length > 0 && (
                <div className="operations-kv">
                  <span className="operations-kv-label">Manifests</span>
                  <span className="operations-kv-value">
                    {map.manifests
                      .map((manifest) => `${manifest.path} (${manifest.dependencies.length} deps)`)
                      .join(' · ')}
                  </span>
                </div>
              )}
              {hubs.length > 0 && (
                <div className="operations-kv">
                  <span className="operations-kv-label">Most imported</span>
                  <span className="operations-kv-value">
                    {hubs.map((hub) => `${hub.path} (${hub.dependents})`).join(', ')}
                  </span>
                </div>
              )}
            </div>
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
              className="settings-secondary operations-btn"
              onClick={() => explainProjectMapNow(focusPath.trim() || null)}
            >
              Explain map
            </button>
            {explanation !== null && (
              <button
                type="button"
                className="settings-secondary operations-btn is-quiet"
                onClick={() => clearProjectMapExplanation()}
              >
                Hide explanation
              </button>
            )}
          </div>
          {explanation !== null && (
            <pre className="operations-pre">{explanation}</pre>
          )}
        </div>
      )}
    </SectionShell>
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
    <SectionShell
      sectionId="saved-tests"
      title="Saved Tests"
      description="Replay a local recording on the active preview tab with one button press. Replay runs locally and makes no model calls."
      iconPath="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"
      status={tests.length > 0 ? `${tests.length} saved` : 'None saved'}
      statusTone={tests.length > 0 ? 'ok' : 'neutral'}
    >
      <div className="operations-band">
        <div className="operations-row">
          <input
            className="operations-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Test name"
            aria-label="Saved test name"
            maxLength={120}
            disabled={!canSaveRecording}
          />
          <button
            type="button"
            className="settings-primary operations-btn"
            disabled={!canSaveRecording}
            onClick={() => void saveCurrent()}
          >
            Save current recording
          </button>
        </div>
        {!canSaveRecording && (
          <p className="operations-inline-note">
            Stop a bug recording in the preview panel to save its localhost steps here.
          </p>
        )}
        {error && <p className="operations-callout is-error">{error}</p>}
        {notice && <p className="operations-callout is-ok">{notice}</p>}
      </div>

      {tests.length === 0 ? (
        <div className="operations-empty">No saved tests yet.</div>
      ) : (
        <ul className="operations-list">
          {tests.map((test) => (
            <li key={test.id} className="operations-item">
              <div className="operations-item-main">
                <div className="operations-item-copy">
                  <strong className="operations-item-title">{test.name}</strong>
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
                    className="settings-secondary operations-btn is-sm"
                    disabled={!activeTabId || Boolean(activeRun?.running)}
                    onClick={() => void replay(test.id)}
                  >
                    Replay on active tab
                  </button>
                  <button
                    type="button"
                    className="settings-secondary operations-btn is-sm is-quiet"
                    onClick={() => void remove(test.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {activeRun && activeRun.testId === test.id && activeRun.result && (
                <div className="operations-subpanel">
                  <p className={activeRun.result.ok ? 'operations-text-ok' : 'operations-text-error'}>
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
    </SectionShell>
  );
}

function ArenaSection({ projectId, rootPath }: { projectId: string; rootPath: string }) {
  const arena = useStore(arenaState);
  const runs = arena.projectId === projectId ? arena.runs : [];
  useEffect(() => {
    if (projectId && !arena.launching) void loadArena(projectId, rootPath || null);
  }, [projectId, rootPath, arena.launching]);

  return (
    <SectionShell
      sectionId="agent-arena"
      title="Agent Arena"
      description="Run history for this project."
      iconPath="M14.5 17.5L3 6V3h3l11.5 11.5M13 19l6-6m-3 3l4 4m-1 1l2-2M14.5 6.5L18 3h3v3l-3.5 3.5M5 14l4 4m-2-1l-3 3m-1-1l2 2"
      status={runs.length > 0 ? `${runs.length} runs` : 'No runs'}
      statusTone={runs.length > 0 ? 'ok' : 'neutral'}
    >
      {runs.length === 0 ? (
        <div className="operations-empty">No Arena or exploratory runs yet.</div>
      ) : (
        <ul className="operations-list">
          {runs.map((run) => (
            <li key={run.id} className="operations-item">
              <div className="operations-item-main">
                <div className="operations-item-copy">
                  <div className="operations-item-title-row">
                    <span className="operations-chip">
                      {run.mode === 'arena' ? 'Arena' : 'Exploratory'}
                    </span>
                    <strong className="operations-item-title">{run.task}</strong>
                  </div>
                  <span className="operations-meta">{formatTime(run.createdAt)}</span>
                </div>
                <div className="operations-actions">
                  <button
                    type="button"
                    className="settings-secondary operations-btn is-sm is-quiet"
                    onClick={() => void deleteArenaRun(projectId, run.id, rootPath || null)}
                  >
                    Remove from history
                  </button>
                </div>
              </div>
              <ul className="operations-path-list">
                {run.competitors.map((competitor, index) => (
                  <li key={`${run.id}-${index}`}>
                    <span>{competitor.name}</span>
                    <span className="operations-meta">
                      {competitor.chatId ? competitor.model || 'CLI default' : competitor.sessionId != null ? `session #${competitor.sessionId}` : 'not started'}
                      {competitor.branch ? ` · ${competitor.branch}` : ''}
                      {competitor.error ? ` · ${competitor.error}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </SectionShell>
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

  const providerOptions: DropdownOption[] = useMemo(
    () => DEPLOYMENT_PROVIDERS.map((item) => ({ value: item.id, label: item.name })),
    [],
  );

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
    <SectionShell
      sectionId="deployment-center"
      title="Deployment Center"
      description="Scans project manifests locally to suggest deployment providers and build commands. No network request is sent until you press a deployment or verification button."
      iconPath="M12 2L4 20l8-4 8 4L12 2z"
      status={plan ? `${plan.detected.length} detected` : 'Idle'}
      statusTone={plan ? 'ok' : 'neutral'}
    >
      <div className="operations-band">
        <div className="operations-row operations-wrap">
          <button
            type="button"
            className="settings-primary operations-btn"
            disabled={!rootPath || scanning}
            onClick={() => void scan()}
          >
            {scanning ? 'Scanning…' : 'Scan deployment setup'}
          </button>
          {!rootPath && <span className="operations-meta">Open a project first.</span>}
        </div>
        {error && <p className="operations-callout is-error">{error}</p>}
      </div>

      {plan && (
        <div className="operations-band operations-band-divided">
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
            <div className="operations-field">
              <span className="operations-field-label">Provider</span>
              <Dropdown
                options={providerOptions}
                value={provider}
                onChange={(next) => setProvider(next as DeploymentProviderId)}
                ariaLabel="Deployment provider"
                boundarySelector={SETTINGS_BOUNDARY}
              />
            </div>
            <div className="operations-field">
              <span className="operations-field-label">Environment</span>
              <Dropdown
                options={ENVIRONMENT_OPTIONS}
                value={environment}
                onChange={(next) => {
                  setEnvironment(next as DeployEnvironment);
                  setConfirmedProduction(false);
                }}
                ariaLabel="Deployment environment"
                boundarySelector={SETTINGS_BOUNDARY}
              />
            </div>
            <label className="operations-field is-wide">
              <span className="operations-field-label">Deploy Hook URL (https)</span>
              <input
                className="operations-input"
                value={hookUrl}
                onChange={(event) => setHookUrl(event.target.value)}
                placeholder="https://…"
                autoComplete="off"
              />
            </label>
            <label className="operations-field">
              <span className="operations-field-label">Provider token (not saved)</span>
              <input
                className="operations-input"
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="off"
              />
            </label>
            <label className="operations-field">
              <span className="operations-field-label">Site / project ID (Netlify)</span>
              <input
                className="operations-input"
                value={siteId}
                onChange={(event) => setSiteId(event.target.value)}
                autoComplete="off"
              />
            </label>
            <label className="operations-field">
              <span className="operations-field-label">Git ref (optional)</span>
              <input
                className="operations-input"
                value={ref}
                onChange={(event) => setRef(event.target.value)}
                autoComplete="off"
              />
            </label>
          </div>
          {def && <p className="operations-inline-note">{def.notes}</p>}
          {needsProductionConfirm && (
            <label className="operations-confirm-box is-warn">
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
              className="settings-primary operations-btn"
              disabled={!canDeploy}
              onClick={() => void deploy()}
            >
              {busy ? 'Sending…' : `Deploy to ${environment}`}
            </button>
            <button
              type="button"
              className="settings-secondary operations-btn"
              disabled={!token.trim() || !def?.verifyUrl}
              onClick={() => void verify()}
            >
              Verify token
            </button>
            {def && (
              <a
                className="settings-link-button operations-btn is-quiet"
                href={def.docsUrl}
                target="_blank"
                rel="noreferrer"
              >
                Provider docs
              </a>
            )}
          </div>
          {verifyMessage && <p className="operations-meta">{verifyMessage}</p>}
          {outcome && (
            <div className="operations-subpanel">
              <p className={outcome.ok ? 'operations-text-ok' : 'operations-text-error'}>
                {outcome.ok ? 'Deployment request accepted' : 'Deployment request failed'}
                {outcome.status ? ` (HTTP ${outcome.status})` : ''}
                {outcome.error ? ` — ${outcome.error}` : ''}
              </p>
              {outcome.request && (
                <p className="operations-meta">
                  Request: <code>{outcome.request.method} {outcome.request.url}</code>
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </SectionShell>
  );
}

function MarketplaceSection({ rootPath }: { rootPath: string }) {
  const [scan, setScan] = useState<MarketplaceScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [registry, setRegistry] = useState<
    Record<string, { loading: boolean; info?: NpmRegistryInfo; error?: string }>
  >({});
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
      [itemId]:
        result.ok && result.info
          ? { loading: false, info: result.info }
          : { loading: false, error: result.error ?? 'Lookup failed.' },
    }));
  }

  const detectedCount = scan
    ? Object.values(scan.installed).filter((state) => state.installed).length
    : 0;

  return (
    <SectionShell
      sectionId="integrations-marketplace"
      title="Integrations Marketplace"
      description="Curated local catalog matched against your project manifests. Loading and matching are offline; a package registry lookup only runs when you press “Check npm”."
      iconPath="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7l8.7 5 8.7-5M12 22V12"
      status={scan ? `${detectedCount} / ${MARKETPLACE_CATALOG.length} detected` : `${MARKETPLACE_CATALOG.length} catalog`}
      statusTone={scan && detectedCount > 0 ? 'ok' : 'neutral'}
    >
      <div className="operations-band">
        <div className="operations-row operations-wrap">
          <button
            type="button"
            className="settings-primary operations-btn"
            disabled={!rootPath || scanning}
            onClick={() => void runScan()}
          >
            {scanning ? 'Scanning…' : 'Scan project integrations'}
          </button>
          {scan ? (
            <span className="operations-meta">
              {detectedCount} of {MARKETPLACE_CATALOG.length} catalog integrations detected ·{' '}
              {scan.dependencies.length} dependencies read from manifests.
            </span>
          ) : (
            !rootPath && <span className="operations-meta">Open a project first.</span>
          )}
        </div>
        {error && <p className="operations-callout is-error">{error}</p>}
      </div>

      {scan && (
        <ul className="operations-list">
          {MARKETPLACE_CATALOG.map((item) => {
            const state = scan.installed[item.id] ?? { installed: false, via: [] };
            const npm = registry[item.id];
            return (
              <li key={item.id} className="operations-item">
                <div className="operations-item-main">
                  <div className="operations-item-copy">
                    <div className="operations-item-title-row">
                      <strong className="operations-item-title">{item.name}</strong>
                      <span className="operations-chip">{item.category}</span>
                      <span className={`operations-status-pill${state.installed ? ' is-ok' : ''}`}>
                        {state.installed ? 'Detected' : 'Not detected'}
                      </span>
                    </div>
                    <p className="operations-meta">{item.description}</p>
                    {state.installed && (
                      <p className="operations-meta">Detected via: {state.via.join(', ')}</p>
                    )}
                    <p className="operations-inline-note">
                      <code>{item.installHint}</code>
                    </p>
                  </div>
                  <div className="operations-actions">
                    {item.packageName && (
                      <button
                        type="button"
                        className="settings-secondary operations-btn is-sm"
                        disabled={Boolean(npm?.loading)}
                        onClick={() => void checkRegistry(item.id, item.packageName!)}
                      >
                        {npm?.loading ? 'Checking…' : `Check npm ${item.packageName}`}
                      </button>
                    )}
                    <a
                      className="settings-link-button operations-btn is-sm is-quiet"
                      href={item.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Docs
                    </a>
                  </div>
                </div>
                {npm?.info && (
                  <p className="operations-meta">
                    npm latest: <code>{npm.info.version}</code>
                    {npm.info.deprecated ? ' (deprecated)' : ''}
                    {npm.info.description ? ` — ${npm.info.description}` : ''}
                  </p>
                )}
                {npm?.error && <p className="operations-callout is-error">{npm.error}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </SectionShell>
  );
}

export default function OperationsSettingsPane({
  projects: passedProjects,
}: {
  projects?: Project[];
} = {}) {
  const activeProj = useStore(activeProject);
  const activeProjId = useStore(activeProjectId) ?? activeProj?.id ?? '';
  const storeProjectsMap = useStore(projectsStore);
  const allProjectConfigs = useStore(allProjectSettings);

  const availableProjects = useMemo(() => {
    const base = passedProjects ?? Array.from(storeProjectsMap.values());
    const list: Project[] = [];
    const seen = new Set<string>();
    const add = (candidate: Project | null | undefined) => {
      if (!candidate) return;
      const key = candidate.root_path ? normalizeProjectPath(candidate.root_path) : candidate.id;
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push(candidate);
    };
    for (const item of base) add(item);
    add(activeProj);
    return list;
  }, [passedProjects, storeProjectsMap, activeProj]);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    () => activeProj?.id ?? activeProjId,
  );

  useEffect(() => {
    if (!selectedProjectId && (activeProj?.id || activeProjId)) {
      setSelectedProjectId(activeProj?.id ?? activeProjId);
    }
  }, [selectedProjectId, activeProj?.id, activeProjId]);

  const selectedProject = useMemo(() => {
    if (selectedProjectId) {
      const match = availableProjects.find(
        (item) =>
          item.id === selectedProjectId ||
          (item.root_path && normalizeProjectPath(item.root_path) === normalizeProjectPath(selectedProjectId)),
      );
      if (match) return match;
    }
    if (activeProj) return activeProj;
    return availableProjects[0] ?? null;
  }, [selectedProjectId, availableProjects, activeProj]);

  const projectId = selectedProject?.id ?? activeProjId ?? '';
  const rootPath =
    workingRootFor(projectId, selectedProject?.root_path ?? null) ?? selectedProject?.root_path ?? '';
  const displayName = selectedProject
    ? projectConfigFor(allProjectConfigs, selectedProject.root_path, selectedProject.id).displayName ||
      selectedProject.name
    : '';

  const projectOptions: DropdownOption[] = useMemo(
    () =>
      availableProjects.map((item) => {
        const label =
          projectConfigFor(allProjectConfigs, item.root_path, item.id).displayName || item.name;
        const isWorkspaceActive =
          Boolean(activeProjId) &&
          (item.id === activeProjId ||
            (Boolean(activeProj?.root_path) &&
              normalizeProjectPath(item.root_path) === normalizeProjectPath(activeProj!.root_path)));
        return {
          value: item.id,
          label,
          // The path stays in the tooltip: in the row it squeezed the name out.
          sublabel: isWorkspaceActive && availableProjects.length > 1 ? 'Active' : undefined,
          tooltip: item.root_path,
        };
      }),
    [availableProjects, allProjectConfigs, activeProjId, activeProj],
  );

  function jumpTo(sectionId: string) {
    const target = document.querySelector(`[data-settings-section="${sectionId}"]`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <div className="operations-pane">
      <div className="operations-overview">
        <div className="operations-project-bar">
          <div className="operations-project-info">
            <span className={`operations-dot${rootPath ? ' is-active' : ''}`} aria-hidden="true" />
            <div className="operations-project-copy">
              <span className="operations-project-title">
                {rootPath ? displayName || 'Active project' : 'No project open'}
              </span>
              <span className="operations-project-path" title={rootPath || undefined}>
                {rootPath || 'Open a project in the workspace to use local snapshots, indexing, saved replays, and scans.'}
              </span>
            </div>
          </div>
          {projectOptions.length > 0 && (
            <div className="operations-project-switcher">
              <Dropdown
                options={projectOptions}
                value={selectedProject?.id ?? ''}
                onChange={(nextId) => setSelectedProjectId(nextId)}
                ariaLabel="Switch project"
                placeholder="Choose project"
                boundarySelector={SETTINGS_BOUNDARY}
              />
            </div>
          )}
        </div>
        <nav className="operations-jump-nav" aria-label="Operations sections">
          {SECTION_NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className="operations-jump-pill"
              onClick={() => jumpTo(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>

      <TimeMachineSection projectId={projectId} rootPath={rootPath} />
      <ProjectMapSection projectId={projectId} rootPath={rootPath} />
      <SavedTestsSection projectId={projectId} rootPath={rootPath} />
      <ArenaSection projectId={projectId} rootPath={rootPath} />
      <DeploymentSection rootPath={rootPath} />
      <MarketplaceSection rootPath={rootPath} />
    </div>
  );
}
