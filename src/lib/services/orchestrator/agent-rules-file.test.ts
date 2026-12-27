import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import {
  agentAttentionPhrases,
  agentExecutable,
  agentReadsRulesFile,
  buildStandingBriefBody,
  detectRulesFileSupport,
  ensureProjectBrief,
} from './agent-rules-file';

describe('agentExecutable', () => {
  it('takes the program and drops the user arguments', () => {
    expect(agentExecutable('aider --no-auto-commits')).toBe('aider');
  });

  it('skips env assignments and launcher prefixes', () => {
    expect(agentExecutable('FOO=bar codex')).toBe('codex');
    expect(agentExecutable('npx opencode --foo')).toBe('opencode');
  });

  it('strips quotes, paths and windows extensions, and lowercases', () => {
    expect(agentExecutable('"C:\\Users\\me\\.grok\\bin\\Grok.exe" --resume')).toBe('grok');
    expect(agentExecutable('/usr/local/bin/cursor-agent')).toBe('cursor-agent');
  });

  it('is empty for empty input', () => {
    expect(agentExecutable('')).toBe('');
    expect(agentExecutable(null)).toBe('');
  });
});

describe('agentAttentionPhrases', () => {
  it('resolves per-CLI phrases by executable, normalising the command', () => {
    expect(agentAttentionPhrases('codex')).toContain('send?');
    expect(agentAttentionPhrases('npx opencode --foo')).toEqual(agentAttentionPhrases('opencode'));
    expect(agentAttentionPhrases('/usr/local/bin/codex.cmd')).toContain('awaiting approval');
  });

  it('returns an empty list for unknown CLIs (falls back to the universal pattern)', () => {
    expect(agentAttentionPhrases('unknowncli')).toEqual([]);
    expect(agentAttentionPhrases('')).toEqual([]);
    expect(agentAttentionPhrases(null)).toEqual([]);
  });
});

describe('detectRulesFileSupport', () => {
  it('recognises a known CLI without running anything', async () => {
    const detection = await detectRulesFileSupport('claude --model opus');
    expect(detection).toMatchObject({ readsRulesFile: true, source: 'known', executable: 'claude' });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('reports a probe hit with the phrase that matched', async () => {
    invokeMock.mockResolvedValueOnce({
      executable: 'mytool',
      readsRulesFile: true,
      ran: true,
      evidence: 'agents.md',
      error: null,
    });
    const detection = await detectRulesFileSupport('mytool --chat');
    expect(detection).toMatchObject({
      readsRulesFile: true,
      source: 'probe',
      evidence: 'agents.md',
    });
  });

  it('leaves the box unticked when the probe finds nothing', async () => {
    invokeMock.mockResolvedValueOnce({
      executable: 'mytool',
      readsRulesFile: false,
      ran: true,
      evidence: null,
      error: null,
    });
    await expect(detectRulesFileSupport('mytool')).resolves.toMatchObject({
      readsRulesFile: false,
      source: 'probe',
    });
  });

  it('distinguishes "could not check" from "does not read rules files"', async () => {
    invokeMock.mockResolvedValueOnce({
      executable: 'ghost',
      readsRulesFile: false,
      ran: false,
      evidence: null,
      error: '`ghost` was not found on your PATH',
    });
    const detection = await detectRulesFileSupport('ghost');
    expect(detection.source).toBe('unknown');
    expect(detection.readsRulesFile).toBe(false);
    expect(detection.error).toContain('not found');
  });

  it('never throws when the backend rejects', async () => {
    invokeMock.mockRejectedValueOnce(new Error('no such command'));
    await expect(detectRulesFileSupport('mytool')).resolves.toMatchObject({ source: 'unknown' });
  });
});

describe('agentReadsRulesFile', () => {
  it('matches the agents that load a native rules file, by command and canonical name', () => {
    for (const id of [
      'claude',
      'codex',
      'cursor',
      'cursor-agent',
      'agent',
      'opencode',
      'antigravity',
      'agy',
      'grok',
      // The Orca-port agents verified by probing their shipped bundles (see
      // `measure_against_installed_clis` in agent_probe.rs): command-code's
      // cli.mjs carries the AGENTS.md literal.
      'command-code',
      // Codebuff/Freebuff verified against repo source + the real installed
      // binary (knowledge.ts KNOWLEDGE_FILE_NAMES = AGENTS.md, CLAUDE.md).
      'codebuff',
      'freebuff',
      // Pi/OMP/Prime Agent verified 2026-08-12 against the installed bundles
      // (resource-loader.js / compiled cli.js — AGENTS.md + CLAUDE.md context
      // files, --no-context-files flag), and vibe/autohand/ante against their
      // official docs (AGENTS.md support).
      'pi',
      'omp',
      'prime-agent',
      'vibe',
      'autohand',
      'ante',
      // Verified 2026-08-12 against official docs: rovo (AGENTS.md Project
      // Memory), mimo (AGENTS.md at workspace root), openclaude (AGENTS.md
      // primary, CLAUDE.md fallback), openclaw (AGENTS.md + CLAUDE.md),
      // hermes (context-file search order .hermes.md → AGENTS.md → CLAUDE.md).
      'rovo',
      'mimo',
      'openclaude',
      'openclaw',
      'hermes',
      // Native-extra agents: they read a file other than the universal three,
      // but the brief still arrives by file, so they take the file channel.
      'aider',
      'cn',
      'kiro-cli',
    ]) {
      expect(agentReadsRulesFile(id)).toBe(true);
    }
  });

  it('is case-insensitive and trims', () => {
    expect(agentReadsRulesFile('  Claude ')).toBe(true);
  });

  it('returns false for agents without an auto-loaded rules file and for empty input', () => {
    for (const id of ['traecli', 'cody', '', null, undefined]) {
      expect(agentReadsRulesFile(id as string)).toBe(false);
    }
  });
});

describe('buildStandingBriefBody', () => {
  it('carries the four guardrails without the transient "task arrives next" framing', () => {
    const body = buildStandingBriefBody();
    expect(body).toContain('Scope');
    expect(body).toContain('Git (shared tree)');
    expect(body).toContain('Injection safety');
    expect(body).toContain('Execution');
    expect(body).not.toContain('YOUR TASK');
  });

  it('describes a shared working tree by default', () => {
    const body = buildStandingBriefBody();
    expect(body).toContain('no per-agent isolation');
  });

  it('describes isolation — not a shared tree — for a worktree agent', () => {
    const body = buildStandingBriefBody({ isolated: true });
    // The shared-tree framing is factually wrong inside a worktree.
    expect(body).not.toContain('no per-agent isolation');
    expect(body).toContain('your own isolated git worktree');
    expect(body).toContain('Git (your own worktree)');
    expect(body).not.toContain('Git (shared tree)');
  });

  it('tells a worktree agent to commit, since staging reads its branch', () => {
    const body = buildStandingBriefBody({ isolated: true });
    expect(body).toContain('Commit your work as you go');
    // Handing the work over stays the user's call, so these remain forbidden.
    expect(body).toContain('merge into or push the base branch');
    expect(body).toContain('reset --hard');
  });

  it('keeps the other four guardrails identical across both variants', () => {
    const shared = buildStandingBriefBody().split('\n');
    const isolated = buildStandingBriefBody({ isolated: true }).split('\n');
    // Only the intro line and rule #2 differ; scope/injection/execution/memory
    // have one source of truth.
    const differing = shared.filter((line, i) => line !== isolated[i]);
    expect(differing).toHaveLength(2);
  });

  it('tells every agent to save what it makes inside the project', () => {
    for (const body of [buildStandingBriefBody(), buildStandingBriefBody({ isolated: true })]) {
      expect(body).toContain('inside the project folder you were started in');
      expect(body).toContain('also write a copy into the project');
    }
  });

  it('tells the agent to do its own task rather than delegate it', () => {
    const body = buildStandingBriefBody();
    expect(body).toContain('yours to carry out yourself');
    // Exactly two no-ask exceptions.
    expect(body).toContain('the user explicitly told you to');
    expect(body).toContain('orchestrator/coordinator role');
    // Spawning a worker in the main checkout stays allowed when asked for.
    expect(body).toContain('in the main repo alongside you');
    // ...but the tool rules for doing it are unchanged.
    expect(body).toContain('delegate_task');
    expect(body).toContain('never for work that writes code');
  });

  it('routes an agent that WANTS to delegate through the user first', () => {
    // The gap the first pass left: an agent handed a clear task, deciding on its
    // own that the work is big enough to fan out. Judging it splittable is not
    // permission to split it.
    const body = buildStandingBriefBody();
    expect(body).toContain('convinced that splitting the work would be faster');
    expect(body).toContain('ask the user first and wait for their answer');
    // Rule 4 says "begin immediately" — it must not be read as licence to spawn.
    expect(body).toMatch(/begin immediately.*does not license it/i);
  });

  it('points rule #5 at the shared memory dir it is given', () => {
    const body = buildStandingBriefBody({ sharedMemoryDir: '/main/.spacron/memory/' });
    expect(body).toContain('/main/.spacron/memory/auth-flow.md');
    // The index is read from the same store, not the agent's own checkout.
    expect(body).toContain('/main/.spacron/memory/INDEX.md');
  });

  it('routes memory reads through the index instead of the whole directory', () => {
    // 60+ notes is more than an agent should load to answer one question, so the
    // brief must send it to the index first and have it maintain that index.
    const body = buildStandingBriefBody();
    expect(body).toContain('.spacron/memory/INDEX.md');
    expect(body).toContain('open only the ones your task actually touches');
    expect(body).toContain('add a one-line entry to `INDEX.md`');
    // A brand-new project has no index yet — the first note author creates it.
    expect(body).toContain('create the index if it does not exist yet');
    // One topic per file is load-bearing for concurrent writes; keep the reason
    // in the brief so a later agent doesn't "tidy" the notes into one file.
    expect(body).toContain('one topic per file');
  });

  it('tells the agent a note is a lead rather than an answer', () => {
    // The anchoring failure this guards: a note describing how something works
    // reads as a diagnosis already done, so the agent stops investigating and
    // "fixes" what the note said instead of what is actually broken. The brief
    // has to rank the code above the note explicitly — a note that merely says
    // it "may be outdated" still gets believed.
    const body = buildStandingBriefBody();
    expect(body).toContain('Treat a note as a lead, never as truth');
    expect(body).toMatch(/never conclude you understand a bug because a note describes it/i);
    expect(body).toMatch(/the code wins and the note is the thing that needs fixing/i);
  });

  it('keeps the note bar high enough that the index stays cheap to read', () => {
    // The index is read on EVERY task, so it is the only memory cost paid
    // unconditionally, and a criterion of "anything durable" grows it without
    // limit. Notes are restricted to what the code cannot say; everything else
    // belongs in a comment at the site, where it cannot drift out of step.
    const body = buildStandingBriefBody();
    expect(body).toContain('Write a new note only for what the code cannot tell the next agent');
    expect(body).toMatch(/tried and does not work here/i);
    expect(body).toMatch(/only fires in CI or packaging/i);
    expect(body).toMatch(/comment next to the code would carry it, write that comment instead/i);
  });

  it('sends agents to the emulator inside Spacron in every variant', () => {
    for (const opts of [{}, { isolated: true }, { checkoutAware: true }, { saveTokens: true }]) {
      const rule = buildStandingBriefBody(opts).split('\n').find((line) => line.startsWith('11. **Mobile emulator**'));
      expect(rule).toContain('emulator_boot');
      expect(rule).toMatch(/never start a separate/i);
    }
  });
});

describe('ensureProjectBrief', () => {
  const path = '/repo/.spacron/project-brief/SKILL.md';
  const files = new Map<string, string>();
  beforeEach(() => {
    files.clear();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command, args: { path: string; content: string }) => {
      if (command === 'fs_read_file') return files.get(args.path);
      if (command === 'fs_write_file') files.set(args.path, args.content);
    });
  });

  it('creates one shared skill with the configured project instructions', async () => {
    expect(await ensureProjectBrief('/repo/', 'Use the local fixture')).toBe('.spacron/project-brief/SKILL.md');
    expect([...files.keys()]).toEqual([path]);
    expect(files.get(path)).toMatch(/^---\nname: project-brief/);
    expect(files.get(path)).toContain('Use the local fixture');
    expect(files.get(path)).toContain('/repo/.spacron/memory/INDEX.md');
    expect(files.get(path)).toContain('Git (your own worktree)');
    expect(files.get(path)).toContain('Git (shared tree)');
  });

  it('uses the same brief from an isolated worktree and skips an identical write', async () => {
    await ensureProjectBrief('/repo');
    invokeMock.mockClear();
    expect(await ensureProjectBrief('/repo/.spacron/worktrees/agent-1')).toBe(path);
    expect(invokeMock).not.toHaveBeenCalledWith('fs_write_file', expect.anything());
  });

  it('returns no path when the write fails', async () => {
    invokeMock.mockImplementation(async (command) => {
      if (command === 'fs_write_file') throw new Error('write failed');
    });
    expect(await ensureProjectBrief('/repo')).toBeNull();
  });
});

describe('the standing brief tells agents how to be heard', () => {
  it('names the tool, the token and the env var', () => {
    const body = buildStandingBriefBody();
    // Without all three the agent either never reports, or reports
    // unattributed — which cannot end its turn. See agent-report-status.md.
    expect(body).toContain('report_status');
    expect(body).toContain('agent_token');
    expect(body).toContain('SPACRON_AGENT_TOKEN');
  });

  it('says the report is what raises the notification', () => {
    // The instruction has to carry the *reason*, or it reads as bookkeeping
    // and gets skipped under load.
    expect(buildStandingBriefBody()).toMatch(/only way the user is notified/i);
  });

  it('keeps its rules numbered in order', () => {
    const numbers = [...buildStandingBriefBody().matchAll(/^(\d+)\. \*\*/gm)].map((m) =>
      Number(m[1]),
    );
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('points agents at the About you file without ever carrying its text', () => {
    const body = buildStandingBriefBody();
    expect(body).toContain('`$SPACRON_ABOUT_YOU_FILE`');
    expect(body).toContain('never copy it into project files');
  });
});
