import { useEffect, useState } from 'react';
import { backendInvoke } from '$lib/services/backend';
import { useStore } from '$lib/react/useStore';
import { activeProject } from '$lib/stores/workspace';
import { currentUrl, createPreviewBrowserTab, ensureProxyRunning } from '$lib/stores/preview';
import { runEmbeddedCommand } from '$lib/stores/embeddedRun';
import { detectVerificationCommands, verificationResults, verificationBusy, verifyProject } from '$lib/stores/runVerify';
import { getActiveAgentTargets, dispatchPromptToAgent } from '$lib/services/agent-target';

export default function RunVerify() {
  const project = useStore(activeProject);
  const results = useStore(verificationResults);
  const busy = useStore(verificationBusy);
  const url = useStore(currentUrl);
  const [run, setRun] = useState('');
  const [previewUrl, setPreviewUrl] = useState('http://localhost:3000');
  const [check, setCheck] = useState('');
  const [checks, setChecks] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState('');
  const [target, setTarget] = useState('');
  useEffect(() => {
    let cancelled = false;
    setRun(''); setCheck(''); setChecks([]); setError(''); setDraft('');
    if (project) void backendInvoke<number>('workspace_detect_port', { path: project.root_path, fallbackPort: 3000 })
      .then((port) => { if (!cancelled) setPreviewUrl(`http://localhost:${port}`); })
      .catch(() => { if (!cancelled) setPreviewUrl('http://localhost:3000'); });
    if (project) void detectVerificationCommands(project.root_path).then((commands) => {
      if (cancelled) return;
      setRun(commands.run); setChecks(commands.checks); setCheck(commands.checks[0] ?? '');
    }).catch(() => {
      if (!cancelled) setError('Automatic detection needs a package.json. Enter the commands for this project below.');
    });
    return () => { cancelled = true; };
  }, [project?.id, project?.root_path]);
  if (!project) return null;
  const result = results[project.id];
  const targets = getActiveAgentTargets();
  const followUp = () => {
    if (!result) return;
    setDraft(`Investigate this verification failure.
Project: ${project.name}
Folder: ${project.root_path}
Preview: ${url}
Command: ${result.command}
Exit code: ${result.exitCode ?? 'unavailable (interrupted or timed out)'}

Output:
${result.output || 'No output captured.'}

Explain the cause, fix the issue, and rerun the relevant checks.`);
    setTarget('');
  };
  return <details className="run-verify" open>
    <summary>Run &amp; Verify</summary>
    <div className="run-verify-controls">
      <label>Dev server<input value={run} onChange={(event) => setRun(event.target.value)} placeholder="npm run dev" /></label>
      <button disabled={!run.trim() || starting} onClick={() => {
        setStarting(true); setError('');
        void runEmbeddedCommand({ key: `preview-server:${project.id}`, command: run, label: 'Dev server', interactive: true }).catch((reason) => setError(String(reason))).finally(() => setStarting(false));
      }}>Start server</button>
      <label>Preview URL<input value={previewUrl} onChange={(event) => setPreviewUrl(event.target.value)} /></label>
      <button onClick={() => {
        void ensureProxyRunning().then((port) => {
          if (!port) throw new Error('Preview could not start. Try again.');
          const destination = new URL(previewUrl);
          if (!['http:', 'https:'].includes(destination.protocol)) throw new Error('Enter an HTTP or HTTPS address.');
          createPreviewBrowserTab(destination.href);
        }).catch((reason) => setError(String(reason)));
      }}>Open in new tab</button>
      <label>Check command<input list="verification-commands" value={check} onChange={(event) => setCheck(event.target.value)} placeholder="npm run check" /></label>
      <datalist id="verification-commands">{checks.map((command) => <option key={command} value={command} />)}</datalist>
      <button disabled={!check.trim() || busy[project.id]} onClick={() => { setError(''); void verifyProject(project.id, check).catch((reason) => setError(String(reason))); }}>
        {busy[project.id] ? 'Checking?' : 'Run check'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {result && <div>
      <p>{result.exitCode === 0 ? 'Passed' : result.exitCode === null ? 'Incomplete' : 'Failed'} ? {result.command} ? {new Date(result.finishedAt).toLocaleTimeString()} ? exit {result.exitCode ?? 'unavailable'}</p>
      <p>Result applies to this run. Later edits require another check.</p>
      <details><summary>Command output</summary><pre>{result.output || 'No output captured.'}</pre></details>
      {result.exitCode !== 0 && <button onClick={followUp}>Prepare agent follow-up</button>}
    </div>}
    {draft && <div className="run-verify-draft">
      <label>Review follow-up<textarea rows={8} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>
      <select aria-label="Agent to receive failure" value={target} onChange={(event) => setTarget(event.target.value)}>
        <option value="">Choose an agent</option>{targets.map((agent) => <option key={agent.id} value={agent.id}>{agent.displayName}</option>)}
      </select>
      <button disabled={!target || !draft.trim()} onClick={() => {
        const agent = targets.find((item) => String(item.id) === target);
        if (agent) void dispatchPromptToAgent(agent, draft).then(() => setDraft('')).catch((reason) => setError(String(reason)));
      }}>Send to agent</button>
    </div>}
  </details>;
}
