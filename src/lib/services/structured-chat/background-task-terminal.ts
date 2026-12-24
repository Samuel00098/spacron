/**
 * Open a structured chat agent's running background task inside Spacron's
 * Terminal panel so the user can watch its live output, just like inspecting
 * background tasks in Claude Code or Codex.
 *
 * - File-backed tasks (Claude Code `local_bash` / `local_agent`): opens a real
 *   shell tab and tails the task's `.output` file live (`Get-Content -Wait` on
 *   PowerShell / `tail -f` on bash/zsh).
 * - In-memory streamed tasks (Codex `commandExecution` and any provider that
 *   emits `toolOutput` deltas without a log file): opens a live output terminal
 *   tab in the Terminal panel and streams new output chunks directly into xterm.
 */
import { get } from '$lib/stores/storeCompat';
import { detectShellKind, type EmbeddedShellKind } from '$lib/services/embeddedCommand';
import { requestRevealTerminalTab } from '$lib/stores/layout';
import { layoutSnapshot } from '$lib/stores/layoutControl';
import { showToast } from '$lib/stores/notification';
import {
  appendOutputTerminalSession,
  createOutputTerminalSession,
  createTerminalSession,
  finishOutputTerminalSession,
  getActiveTerminalProjectId,
  getSessionOutputLength,
  hasLiveTerminalSession,
  noProjectTerminalId,
  onSessionExit,
  sendPromptToSession,
  setActiveSession,
  setActiveTerminalProject,
  updateSessionTitle,
} from '$lib/stores/terminal';
import { activeProject } from '$lib/stores/workspace';
import type { StructuredBackgroundTask } from './codex-session';
import type { StructuredChatAgent } from './panes';
import { structuredChatProvider } from './registry';
import { recordForPane, structuredSessions } from './session-store';

const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]+$/;
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;

interface ActiveViewer {
  terminalSessionId: number;
  cleanup?: () => void;
}

const activeViewers = new Map<string, ActiveViewer>();
let exitListenerInstalled = false;

function ensureExitCleanup(): void {
  if (exitListenerInstalled) return;
  exitListenerInstalled = true;
  onSessionExit(({ sessionId }) => {
    for (const [key, viewer] of activeViewers) {
      if (viewer.terminalSessionId === sessionId) {
        viewer.cleanup?.();
        activeViewers.delete(key);
      }
    }
  });
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sanitizeLabel(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function truncateTitle(value: string, maxLen: number): string {
  const clean = sanitizeLabel(value);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Build a cross-platform shell command that live-tails a background task's
 * output file in a terminal tab. Returns `null` when the task has no file on
 * disk (for example Codex in-memory `commandExecution` streams).
 */
export function buildBackgroundTaskWatchCommand(opts: {
  task: StructuredBackgroundTask;
  agent?: StructuredChatAgent | null;
  nativeSessionId?: string | null;
  shellKind?: EmbeddedShellKind;
}): string | null {
  const { task, agent, nativeSessionId } = opts;
  const shellKind = opts.shellKind ?? detectShellKind();
  const outputFile = task.outputFile?.trim() || null;
  const label = sanitizeLabel(task.description || task.command || task.id) || 'Background task';

  if (outputFile) {
    if (shellKind === 'sh') {
      const qPath = quotePosix(outputFile);
      const qLabel = quotePosix(`[Background task] ${label}`);
      return `printf '%s\\n\\n' ${qLabel}; i=0; while [ ! -f ${qPath} ] && [ "$i" -lt 20 ]; do sleep 0.25; i=$((i+1)); done; if [ -f ${qPath} ]; then tail -n 200 -f ${qPath}; else echo "Output file not found: "${qPath}; fi`;
    }
    const qPath = quotePowerShell(outputFile);
    const qLabel = quotePowerShell(`[Background task] ${label}`);
    const psBody = `Write-Host ${qLabel} -ForegroundColor Cyan; Write-Host ''; $p = ${qPath}; for ($i=0; -not (Test-Path -LiteralPath $p) -and $i -lt 20; $i++) { Start-Sleep -Milliseconds 250 }; if (Test-Path -LiteralPath $p) { Get-Content -LiteralPath $p -Wait -Tail 200 } else { Write-Host ('Output file not found: ' + $p) -ForegroundColor Yellow }`;
    if (shellKind === 'cmd') {
      return `powershell -NoLogo -NoProfile -Command "${psBody.replace(/"/g, '\\"')}"`;
    }
    return psBody;
  }

  // Claude Code writes background task output under `<TEMP>/claude/<hash>/<session>/tasks/<taskId>.output`.
  if (agent === 'claude' && SAFE_TASK_ID_RE.test(task.id)) {
    const fileName = `${task.id}.output`;
    const sessionHint = nativeSessionId && SAFE_SESSION_ID_RE.test(nativeSessionId) ? nativeSessionId : null;
    if (shellKind === 'sh') {
      const qLabel = quotePosix(`[Background task] ${label}`);
      const qFile = quotePosix(fileName);
      const sessionFilter = sessionHint ? ` -path ${quotePosix(`*/${sessionHint}/tasks/${fileName}`)}` : '';
      return `printf '%s\\n\\n' ${qLabel}; base="\${TMPDIR:-/tmp}"; f="$(find "$base" /tmp -maxdepth 5 -type f${sessionFilter} -name ${qFile} 2>/dev/null | head -n 1)"; if [ -z "$f" ] && [ -n "${sessionHint ?? ''}" ]; then f="$(find "$base" /tmp -maxdepth 5 -type f -name ${qFile} 2>/dev/null | head -n 1)"; fi; if [ -n "$f" ]; then tail -n 200 -f "$f"; else echo "Waiting for task output (${fileName})..."; fi`;
    }
    const qLabel = quotePowerShell(`[Background task] ${label}`);
    const qFile = quotePowerShell(fileName);
    const preferExpr = sessionHint
      ? `$hits | Where-Object { $_.FullName -like ${quotePowerShell(`*\\${sessionHint}\\tasks\\${fileName}`)} } | Select-Object -First 1`
      : '$null';
    const psBody = `Write-Host ${qLabel} -ForegroundColor Cyan; Write-Host ''; $root = Join-Path $env:TEMP 'claude'; $f = $null; for ($i=0; -not $f -and $i -lt 12; $i++) { if (Test-Path -LiteralPath $root) { $hits = @(Get-ChildItem -LiteralPath $root -Recurse -Filter ${qFile} -File -ErrorAction SilentlyContinue); $f = ${preferExpr}; if (-not $f) { $f = $hits | Sort-Object LastWriteTime -Descending | Select-Object -First 1 } }; if (-not $f) { Start-Sleep -Milliseconds 250 } }; if ($f) { Get-Content -LiteralPath $f.FullName -Wait -Tail 200 } else { Write-Host 'No output file found for background task ${task.id}.' -ForegroundColor Yellow }`;
    if (shellKind === 'cmd') {
      return `powershell -NoLogo -NoProfile -Command "${psBody.replace(/"/g, '\\"')}"`;
    }
    return psBody;
  }

  return null;
}

async function waitForShellReady(sessionId: number, maxWaitMs = 900): Promise<void> {
  const startedAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 180));
  while (Date.now() - startedAt < maxWaitMs) {
    if (getSessionOutputLength(sessionId) > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function formatStreamHeader(task: StructuredBackgroundTask): string {
  const label = sanitizeLabel(task.description || task.command || task.id) || 'Background task';
  const cmd = task.command && task.command.trim() !== label ? `\x1b[2m$ ${sanitizeLabel(task.command)}\x1b[0m\n` : '';
  return `\x1b[36m[Background task] ${label}\x1b[0m\n${cmd}\n`;
}

export async function openBackgroundTaskInTerminal(opts: {
  chatSessionId: number;
  agent: StructuredChatAgent;
  task: StructuredBackgroundTask;
  cwd?: string | null;
  savedThreadId?: string | null;
  standalone?: boolean;
  /** False when a phone asked: the desktop stays on whatever it is showing. */
  reveal?: boolean;
}): Promise<number | null> {
  ensureExitCleanup();

  const { chatSessionId, agent, task, savedThreadId, standalone, reveal = true } = opts;
  const show = (id: number) => {
    if (!reveal) return;
    setActiveSession(id);
    requestRevealTerminalTab();
  };
  const key = `${chatSessionId}:${task.id}`;
  const existing = activeViewers.get(key);
  if (existing && hasLiveTerminalSession(existing.terminalSessionId)) {
    show(existing.terminalSessionId);
    return existing.terminalSessionId;
  }
  if (existing) {
    existing.cleanup?.();
    activeViewers.delete(key);
  }

  const record = (savedThreadId ? get(structuredSessions)[savedThreadId] : null) ?? recordForPane(chatSessionId);
  const currentProject = get(activeProject);
  const isNoProject = Boolean(standalone || !currentProject?.id || !record?.projectId && !currentProject?.id);
  const ownerId = isNoProject
    ? noProjectTerminalId(savedThreadId ?? record?.id ?? null)
    : (record?.projectId ?? currentProject?.id ?? getActiveTerminalProjectId());

  if (!ownerId) {
    showToast('Open a project or chat workspace to view background tasks in a terminal.', 'warning');
    return null;
  }

  if (reveal && !currentProject?.id) {
    setActiveTerminalProject(ownerId);
  }

  const isDev = !isNoProject && get(layoutSnapshot).ambient === 'development';
  const resolvedCwd = (opts.cwd && opts.cwd !== '.' ? opts.cwd : null)
    ?? (record?.cwd && record.cwd !== '.' ? record.cwd : null)
    ?? currentProject?.root_path
    ?? undefined;
  const tabTitle = truncateTitle(task.description || task.command || 'Background task', 32) || 'Background task';

  const watchCmd = buildBackgroundTaskWatchCommand({
    task,
    agent,
    nativeSessionId: record?.nativeSessionId ?? null,
  });

  if (watchCmd) {
    const termId = await createTerminalSession(resolvedCwd, undefined, ownerId, { isDev });
    if (termId === null) {
      showToast('Could not open a terminal for this background task.', 'error');
      return null;
    }
    updateSessionTitle(termId, tabTitle);
    show(termId);
    activeViewers.set(key, { terminalSessionId: termId });
    await waitForShellReady(termId);
    if (hasLiveTerminalSession(termId)) {
      sendPromptToSession(termId, watchCmd);
    }
    return termId;
  }

  // In-memory live output stream (Codex commandExecution, etc.) rendered directly
  // in a live xterm tab inside Spacron's Terminal panel.
  const provider = structuredChatProvider(agent);
  const initialState = provider?.get(chatSessionId);
  const initialItem = initialState?.items.find((item) => item.id === task.id);
  const initialBody = initialItem?.toolOutput ?? '';
  let writtenLen = initialBody.length;
  let completed = false;
  let unsubscribe: (() => void) | null = null;

  const termId = createOutputTerminalSession({
    projectId: ownerId,
    title: tabTitle,
    cwd: resolvedCwd ?? null,
    isDev,
    initialOutput: `${formatStreamHeader(task)}${initialBody || '\x1b[2mWaiting for output…\x1b[0m\n'}`,
    onClose: () => {
      unsubscribe?.();
      unsubscribe = null;
      if (activeViewers.get(key)?.terminalSessionId === termId) {
        activeViewers.delete(key);
      }
    },
  });

  let showedWaitingPlaceholder = !initialBody;

  if (provider) {
    unsubscribe = provider.subscribe(() => {
      if (!hasLiveTerminalSession(termId)) {
        unsubscribe?.();
        unsubscribe = null;
        return;
      }
      const state = provider.get(chatSessionId);
      if (!state) return;
      const item = state.items.find((entry) => entry.id === task.id);
      const fullOutput = item?.toolOutput ?? '';
      if (fullOutput.length > writtenLen) {
        if (showedWaitingPlaceholder) {
          showedWaitingPlaceholder = false;
          appendOutputTerminalSession(termId, '\n');
        }
        appendOutputTerminalSession(termId, fullOutput.slice(writtenLen));
        writtenLen = fullOutput.length;
      }
      const stillListed = state.backgroundTasks?.some((entry) => entry.id === task.id) ?? false;
      const itemDone = item?.toolStatus === 'done' || item?.toolStatus === 'error';
      if (!completed && (!stillListed || itemDone)) {
        completed = true;
        const failed = item?.toolStatus === 'error';
        appendOutputTerminalSession(
          termId,
          failed ? '\n\x1b[31m[Background task failed]\x1b[0m\n' : '\n\x1b[2m[Background task finished]\x1b[0m\n',
        );
        finishOutputTerminalSession(termId, failed ? 1 : 0);
        unsubscribe?.();
        unsubscribe = null;
      }
    });
  }

  activeViewers.set(key, {
    terminalSessionId: termId,
    cleanup: () => {
      unsubscribe?.();
      unsubscribe = null;
    },
  });

  show(termId);
  return termId;
}

export function __resetBackgroundTaskViewersForTests(): void {
  for (const viewer of activeViewers.values()) viewer.cleanup?.();
  activeViewers.clear();
}
