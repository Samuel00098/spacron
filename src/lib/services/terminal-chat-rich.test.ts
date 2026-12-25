import { describe, expect, it } from 'vitest';
import type { TerminalChatItem } from './terminal-chat';
import {
  fileChangesFor,
  formatMessageTimestamp,
  forkArgs,
  hasTodosInCurrentTurn,
  latestTodos,
  shouldShowTodoDock,
  markdownTodosFor,
  lineDiff,
  mentionAt,
  opensInTerminal,
  slashCommandsFor,
  openedPullRequests,
  parseApplyPatch,
  rollupChanges,
  runGlyph,
  runSentence,
  toolCategory,
  toolLine,
  slashQuery,
  subagentFor,
  trailingUsageLimit,
  usageLimitIn,
  withContext,
  runMedia,
  toolLine as lineFor,
} from './terminal-chat-rich';

const tool = (name: string, toolData: unknown, extra: Partial<TerminalChatItem> = {}): TerminalChatItem => ({
  id: `${name}-${Math.random()}`,
  kind: 'tool',
  text: '',
  toolName: name,
  toolStatus: 'done',
  toolData,
  ...extra,
});

describe('terminal chat rich helpers', () => {
  it('diffs lines and keeps context around changes', () => {
    const lines = lineDiff('a\nb\nc', 'a\nB\nc\nd');
    expect(lines).toEqual([
      { type: 'ctx', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'ctx', text: 'c' },
      { type: 'add', text: 'd' },
    ]);
    const long = lineDiff(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), Array.from({ length: 20 }, (_, i) => (i === 10 ? 'x' : `l${i}`)).join('\n'));
    const shown = withContext(long, 2);
    expect(shown.filter((l) => l?.type === 'ctx')).toHaveLength(4);
  });

  it('reads Claude edits, writes and Codex patches', () => {
    const edit = fileChangesFor(tool('Edit', { file_path: 'src/a.ts', old_string: 'x\ny', new_string: 'x\nz' }));
    expect(edit).toMatchObject([{ path: 'src/a.ts', kind: 'edit', added: 1, removed: 1 }]);
    const write = fileChangesFor(tool('Write', { file_path: 'b.md', content: 'one\ntwo' }));
    expect(write).toMatchObject([{ kind: 'write', added: 2, removed: 0 }]);
    const patch = parseApplyPatch('*** Begin Patch\n*** Update File: a.rs\n@@\n-old\n+new\n ctx\n*** Add File: b.rs\n+hi\n*** End Patch');
    expect(patch).toMatchObject([
      { path: 'a.rs', kind: 'edit', added: 1, removed: 1 },
      { path: 'b.rs', kind: 'write', added: 1 },
    ]);
    expect(fileChangesFor(tool('Edit', { file_path: 'a', old_string: 'x', new_string: 'y' }, { toolStatus: 'error' }))).toEqual([]);
  });

  it('includes Antigravity edits and completed path-only changes without counting reads or pending edits', () => {
    const items = [
      tool('edit_file', { Path: 'src/a.ts', Target: 'old', Replacement: 'new' }),
      tool('write_file', { Path: 'src/b.ts', Content: 'new file' }),
      tool('Edit', undefined, { toolInput: '{"path":"src/c.ts"}' }),
      tool('Read', { path: 'src/read.ts', content: 'read output' }),
      tool('Edit', { path: 'src/pending.ts' }, { toolStatus: 'running' }),
      tool('Edit', { path: 'src/failed.ts' }, { toolStatus: 'error' }),
    ];
    expect(rollupChanges(items)).toEqual([
      { path: 'src/a.ts', added: 1, removed: 1, created: false, deleted: false },
      { path: 'src/b.ts', added: 1, removed: 0, created: true, deleted: false },
      { path: 'src/c.ts', added: 0, removed: 0, created: false, deleted: false },
    ]);
  });

  it('rolls a turn up per file', () => {
    const items = [
      tool('Write', { file_path: 'n.ts', content: 'a' }),
      tool('Edit', { file_path: 'n.ts', old_string: 'a', new_string: 'b' }),
      tool('Edit', { file_path: 'm.ts', old_string: 'a', new_string: 'b' }),
    ];
    expect(rollupChanges(items)).toEqual([
      { path: 'n.ts', added: 2, removed: 1, created: true, deleted: false },
      { path: 'm.ts', added: 1, removed: 1, created: false, deleted: false },
    ]);
  });

  it('finds the latest to-do list from any CLI', () => {
    const items = [
      tool('TodoWrite', { todos: [{ content: 'Old', status: 'pending' }] }),
      tool('update_plan', { plan: [{ step: 'Read', status: 'completed' }, { step: 'Write', status: 'inProgress' }] }),
    ];
    expect(latestTodos(items)).toEqual([
      { text: 'Read', status: 'completed' },
      { text: 'Write', status: 'in_progress' },
    ]);
    expect(latestTodos([tool('Bash', null)])).toBeNull();
  });

  it('parses Antigravity update_steps, ACP plan entries, JSON toolInput, Claude TaskCreate/TaskUpdate, and markdown checklists', () => {
    // Antigravity update_steps (`steps` array with `title` + `status`)
    expect(latestTodos([
      tool('update_steps', {
        steps: [
          { title: 'Inspect codebase', status: 'done' },
          { title: 'Edit files', status: 'in_progress' },
          { title: 'Run tests', status: 'pending' },
        ],
      }),
    ])).toEqual([
      { text: 'Inspect codebase', status: 'completed' },
      { text: 'Edit files', status: 'in_progress' },
      { text: 'Run tests', status: 'pending' },
    ]);

    // JSON-only toolInput (no toolData)
    expect(latestTodos([
      tool('update_plan', null, { toolInput: JSON.stringify({ entries: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'pending' }] }) }),
    ])).toEqual([
      { text: 'Step 1', status: 'completed' },
      { text: 'Step 2', status: 'pending' },
    ]);

    // Claude Code stateful TaskCreate / TaskUpdate
    const taskFlow: TerminalChatItem[] = [
      tool('TaskCreate', { subject: 'Audit routes', activeForm: 'Auditing routes' }, { toolOutput: 'Created task #1' }),
      tool('TaskCreate', { subject: 'Add tests' }, { toolOutput: 'Created task #2' }),
      tool('TaskUpdate', { taskId: '1', status: 'in_progress' }),
      tool('TaskUpdate', { taskId: '2', status: 'completed' }),
    ];
    expect(latestTodos(taskFlow)).toEqual([
      { text: 'Auditing routes', status: 'in_progress' },
      { text: 'Add tests', status: 'completed' },
    ]);

    // Universal markdown checklist fallback for agents without a native todo tool
    expect(markdownTodosFor('Plan:\n- [x] Read code\n- [/] Implement fix\n- [ ] Verify')).toEqual([
      { text: 'Read code', status: 'completed' },
      { text: 'Implement fix', status: 'in_progress' },
      { text: 'Verify', status: 'pending' },
    ]);
    // Ignores fenced code blocks and single-item lists
    expect(markdownTodosFor('```md\n- [x] One\n- [ ] Two\n```')).toBeNull();
    expect(markdownTodosFor('- [ ] Only one item')).toBeNull();

    expect(hasTodosInCurrentTurn([
      { id: 'u1', kind: 'user', text: 'Do it' },
      { id: 'a1', kind: 'assistant', text: '- [x] Done\n- [ ] Next' },
    ])).toBe(true);
    expect(hasTodosInCurrentTurn([
      { id: 'a1', kind: 'assistant', text: '- [x] Done\n- [ ] Next' },
      { id: 'u2', kind: 'user', text: 'Thanks' },
      { id: 'a2', kind: 'assistant', text: 'You are welcome!' },
    ])).toBe(false);

    // Todo dock leaves the chat once every task is completed
    expect(shouldShowTodoDock(null)).toBe(false);
    expect(shouldShowTodoDock([])).toBe(false);
    expect(shouldShowTodoDock([
      { text: 'Step 1', status: 'completed' },
      { text: 'Step 2', status: 'in_progress' },
    ])).toBe(true);
    expect(shouldShowTodoDock([
      { text: 'Step 1', status: 'completed' },
      { text: 'Step 2', status: 'completed' },
    ])).toBe(false);
  });

  it('recognises subagents and opened pull requests', () => {
    expect(subagentFor(tool('Agent', { description: 'Search', prompt: 'find x', subagent_type: 'Explore' }))).toEqual({
      description: 'Search', type: 'Explore', prompt: 'find x',
    });
    expect(subagentFor(tool('Bash', { command: 'ls' }))).toBeNull();
    const pr = tool('Bash', null, { toolInput: 'gh pr create --fill', toolOutput: 'https://github.com/o/r/pull/12\n' });
    expect(openedPullRequests(pr)).toEqual(['https://github.com/o/r/pull/12']);
    expect(openedPullRequests(tool('Bash', null, { toolInput: 'gh pr view', toolOutput: 'https://github.com/o/r/pull/12' }))).toEqual([]);
  });

  it('reads usage-limit resets', () => {
    const now = new Date(2026, 10, 20, 13, 0).getTime();
    expect(usageLimitIn('Claude AI usage limit reached|1763650800', now)?.resetsAt).toBe(1763650800000);
    const at = usageLimitIn("You've hit your usage limit. Try again at 3:05 PM.", now)!;
    expect(new Date(at.resetsAt!).getHours()).toBe(15);
    expect(new Date(at.resetsAt!).getMinutes()).toBe(5);
    expect(usageLimitIn('5-hour limit reached ∙ resets in 2h 30m', now)?.resetsAt).toBe(now + 150 * 60_000);
    expect(usageLimitIn('All good here', now)).toBeNull();
    const items: TerminalChatItem[] = [
      { id: 'u', kind: 'user', text: 'go' },
      { id: 'a', kind: 'assistant', text: 'Usage limit reached|1763650800' },
    ];
    expect(trailingUsageLimit(items)?.id).toBe('a');
    expect(trailingUsageLimit([...items, { id: 'u2', kind: 'user', text: 'continue' }])).toBeNull();
  });

  it('parses composer triggers and fork args', () => {
    expect(slashQuery('/comp')).toBe('comp');
    expect(slashQuery('/compact now')).toBeNull();
    expect(mentionAt('look at @src/li', 15)).toEqual({ start: 8, query: 'src/li' });
    expect(mentionAt('mail me@x', 9)).toBeNull();
    expect(mentionAt('see @"My Docs/no', 16)).toEqual({ start: 4, query: 'My Docs/no' });
    expect(mentionAt('see @"My Docs/" and', 19)).toBeNull();
    expect(forkArgs('codex', 'abc')).toBe('fork abc');
    expect(forkArgs('opencode', 'abc')).toBeNull();
  });

  it('classifies tool calls the way Orca labels them', () => {
    const read = tool('Read', null, { toolInput: 'src/lib/App.tsx' });
    const bash = tool('Bash', null, { toolInput: 'npm test' });
    const codexRead = tool('shell', null, { toolInput: 'sed -n 1,80p src/main.rs' });
    const grep = tool('Grep', null, { toolInput: 'useStore' });
    const edit = tool('Edit', { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' });
    const mcp = tool('mcp__spacron-mcp__report_status', null, { toolInput: '{}' });
    expect([read, bash, codexRead, grep, edit, mcp].map(toolCategory)).toEqual(['read', 'command', 'read', 'search', 'fileChange', 'mcp']);
    expect(toolLine(read, false)).toMatchObject({ verb: 'Read', target: 'App.tsx', context: 'src/lib' });
    expect(toolLine({ ...bash, toolStatus: 'running' }, true)).toMatchObject({ verb: 'Running', target: 'npm test', code: true });
    expect(toolLine(bash, true).verb).toBe('Ran');
    expect(toolLine(edit, false)).toMatchObject({ verb: 'Edited', target: 'a.ts', added: 1, removed: 1 });
    expect(toolLine(mcp, false)).toMatchObject({ target: 'report status', context: 'spacron-mcp' });
    expect(toolLine(tool('Read', null, { toolInput: 'x.ts', toolStatus: 'error' }), false).verb).toBe('Tried to read');
  });

  it('writes the run header as one sentence', () => {
    const items = [
      tool('Read', null, { toolInput: 'a.ts' }),
      tool('Read', null, { toolInput: 'b.ts' }),
      tool('Grep', null, { toolInput: 'x' }),
      tool('Bash', null, { toolInput: 'npm test' }),
    ];
    expect(runSentence(items, false)).toBe('Read 2 files, searched 1 time, and ran 1 command');
    expect(runSentence(items.slice(0, 2), true)).toBe('Reading 2 files');
    expect(runSentence(items.slice(2), false)).toBe('Searched 1 time and ran 1 command');
    expect(runGlyph(items.slice(0, 2))).toBe('eye');
    expect(runGlyph(items)).toBe('wrench');
    const edits = [
      tool('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
      tool('Edit', { file_path: 'a.ts', old_string: 'y', new_string: 'z' }),
    ];
    expect(runSentence(edits, false)).toBe('Edited 1 file');
  });

  it('keeps slash commands in the chat unless they open a TUI screen (Orca)', () => {
    expect(opensInTerminal('codex', '/compact')).toBe(false);
    expect(opensInTerminal('codex', '/resume')).toBe(true);
    // With an argument there is no picker to show.
    expect(opensInTerminal('codex', '/resume abc')).toBe(false);
    expect(opensInTerminal('claude', '/context')).toBe(false);
    expect(opensInTerminal('claude', '/rewind')).toBe(true);
    expect(opensInTerminal('opencode', '/models')).toBe(true);
    expect(slashCommandsFor('grok')).toEqual([]);
    expect(slashCommandsFor('pi').map((c) => c.name)).toContain('/compact');
  });
});

it('shows the local date and 12-hour time on messages, including today', () => {
  const today = new Date();
  today.setHours(22, 4, 0, 0);
  expect(formatMessageTimestamp(today.getTime())).toBe(`${today.getMonth() + 1}/${today.getDate()} 10:04 PM`);
  expect(formatMessageTimestamp(new Date(2026, 10, 18, 0, 5).getTime())).toBe('11/18 12:05 AM');
});

describe('pictures in the activity line', () => {
  const call = (toolName: string, toolInput: string, more: Partial<TerminalChatItem> = {}): TerminalChatItem =>
    ({ id: toolInput, kind: 'tool', text: '', toolName, toolInput, toolStatus: 'done', ...more });

  it('says viewed for pictures, apart from the files that were read', () => {
    const items = [call('Read', 'C:/a/one.png'), call('view_image', JSON.stringify({ path: 'two.jpg' })), call('Read', 'a.ts')];
    expect(runSentence(items, false)).toBe('Viewed 2 images and read 1 file');
    expect(runMedia(items).map((ref) => ref.path)).toEqual(['C:/a/one.png', 'two.jpg']);
    expect(lineFor(items[0], false)).toMatchObject({ verb: 'Viewed', target: 'one.png' });
  });

  it('takes what a tool worked from, not what it writes, searches or failed on', () => {
    const paths = (item: TerminalChatItem) => runMedia([item]).map((ref) => ref.path);
    expect(paths(call('mcp__x__generate_image', JSON.stringify({ prompt: 'like a.png', input_paths: ['ref.png'], output_path: 'new.png' })))).toEqual(['ref.png']);
    expect(paths(call('Bash', 'ffmpeg -i "C:/v/in.mp4" -vf scale=2 small.mp4'))).toEqual(['C:/v/in.mp4']);
    expect(paths(call('Glob', 'C:/a/one.png'))).toEqual([]);
    expect(paths(call('Read', 'gone.png', { toolStatus: 'error' }))).toEqual([]);
  });
});

describe('edits that do not come from an edit tool', () => {
  const tool = (more: Partial<TerminalChatItem>): TerminalChatItem => ({ id: 't', kind: 'tool', text: '', toolStatus: 'done', ...more });

  it('counts the files a Claude shell command changed, and still reads as a command', () => {
    const item = tool({ toolName: 'Bash', toolInput: 'python fix.py', toolData: { command: 'python fix.py', bashEditDiff: {
      files: [
        { filePath: 'a.ts', hunks: [{ lines: [' x', '-b\r', '+c\r', '+d'] }] },
        { filePath: 'new.md', created: true, hunks: [{ lines: ['+one'] }], changedLines: { added: 90, removed: 0 } },
        { filePath: 'old.ts', deleted: true, hunks: [{ lines: ['-gone'] }] },
      ],
      moreFiles: 1,
      changedFiles: ['a.ts', 'new.md', 'old.ts', 'past-the-limit.ts'],
    } } });
    expect(rollupChanges([item])).toEqual([
      { path: 'a.ts', added: 2, removed: 1, created: false, deleted: false },
      { path: 'new.md', added: 90, removed: 0, created: true, deleted: false },
      { path: 'old.ts', added: 0, removed: 1, created: false, deleted: true },
      { path: 'past-the-limit.ts', added: 0, removed: 0, created: false, deleted: false },
    ]);
    expect(lineFor(item, false)).toMatchObject({ verb: 'Ran', target: 'python fix.py' });
  });

  it('reads a Codex patch kept only as text, and Pi edits', () => {
    const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n+z\n*** End Patch';
    expect(rollupChanges([tool({ toolName: 'apply_patch', toolInput: patch })])).toMatchObject([{ path: 'a.ts', added: 2, removed: 1 }]);
    const edits = JSON.stringify({ path: 'b.ts', edits: [{ oldText: 'x', newText: 'y' }] });
    expect(rollupChanges([tool({ toolName: 'edit', toolInput: edits })])).toMatchObject([{ path: 'b.ts', added: 1, removed: 1 }]);
  });
});
