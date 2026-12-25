import { describe, expect, it } from 'vitest';
import type { TerminalChatItem } from './terminal-chat';
import { commandWrites, filesNamed, pathKey, stillShows, unreportedFiles, type ChangedFile } from './turn-file-owners';

const ROOT = 'C:/Users/Some One/app';
const START = Date.parse('2026-01-01T10:00:00Z');
const at = (seconds: number) => START + seconds * 1000;
const iso = (seconds: number) => new Date(at(seconds)).toISOString();

function run(command: string, seconds = 10, extra: Partial<TerminalChatItem> = {}): TerminalChatItem {
  return { id: `run-${seconds}`, kind: 'tool', text: '', toolName: 'Bash', toolInput: command, toolStatus: 'done', time: iso(seconds), ...extra };
}
const says = (seconds: number): TerminalChatItem => ({ id: `say-${seconds}`, kind: 'assistant', text: 'ok', time: iso(seconds) });
const edits = (path: string, seconds = 10): TerminalChatItem => ({
  id: 'edit', kind: 'tool', text: '', toolName: 'Edit', toolStatus: 'done', time: iso(seconds), toolData: { file_path: path, old_string: 'a', new_string: 'b' },
});
const changed = (path: string, seconds: number | null = 11, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  path, status: seconds === null ? 'deleted' : 'modified', added: 1, removed: 0, modifiedMs: seconds === null ? null : at(seconds), appWriteMs: null, lines: [], ...extra,
});
const actor = (...items: TerminalChatItem[]) => ({ cwd: ROOT, items });
const owners = (files: ChangedFile[], mine: TerminalChatItem[], ...others: TerminalChatItem[][]) =>
  Object.fromEntries(unreportedFiles(ROOT, files, START, actor(...mine), others.map((items) => actor(...items))).map(({ file, owner }) => [file.path, owner]));

describe('commandWrites', () => {
  const names = (command: string, path: string, cwd = ROOT) => commandWrites(command, cwd).names(pathKey(ROOT, path));
  it.each([
    ['echo hi > src/a.ts', 'src/a.ts'],
    ['echo hi >> "src/my file.ts" 2>&1', 'src/my file.ts'],
    ["cat > src/a.ts <<'EOF'\nrm src/b.ts\nEOF", 'src/a.ts'],
    ["sed -i 's/a/b/' src/a.ts", 'src/a.ts'],
    ['cd src && touch a.ts', 'src/a.ts'],
    ['npm test | tee out.log', 'out.log'],
    ['mv src/old.ts src/new.ts', 'src/old.ts'],
    ['mv src/old.ts src/new.ts', 'src/new.ts'],
    ['cp a.txt src', 'src/a.txt'],
    ['rm -rf src/gone', 'src/gone/deep/x.ts'],
    ['rm src/*.tmp', 'src/x.tmp'],
    ['npx prettier --write src/a.ts', 'src/a.ts'],
    [`rm "C:\\Users\\Some One\\app\\src\\a.ts"`, 'src/a.ts'],
    ['rm "/c/Users/Some One/app/src/a.ts"', 'src/a.ts'],
    ['git checkout -- src/a.ts', 'src/a.ts'],
    ['npm install lodash', 'node_modules'],
    ['cd src && pnpm add x', 'src/pnpm-lock.yaml'],
    ['cargo test --lib', 'target'],
    [`python - <<'EOF'\nfrom pathlib import Path\nPath("src/a.ts").write_text("x")\nEOF`, 'src/a.ts'],
  ])('%s names %s', (command, path) => expect(names(command, path)).toBe(true));

  it.each([
    ["cat > src/a.ts <<'EOF'\nrm src/b.ts\nEOF", 'src/b.ts'],
    ['cp src/a.ts src/b.ts', 'src/a.ts'],
    ['cat src/a.ts > out.txt', 'src/a.ts'],
    ['npm run build', 'src/a.ts'],
    ['npm install -g x', 'node_modules'],
    ['rm -rf . ', 'src/a.ts'],
    ['rm -rf src/go', 'src/gone.ts'],
    ['echo hi > other/a.ts', 'src/a.ts'],
  ])('%s does not name %s', (command, path) => expect(names(command, path)).toBe(false));

  it('knows commands that only read', () => {
    for (const command of ['cat a.ts', 'rg foo src | head -5', 'git status && git log -3', 'ls 2>/dev/null', "sed -n '1,5p' a.ts"]) {
      expect(commandWrites(command, ROOT).mayWrite, command).toBe(false);
    }
    for (const command of ['npm run build', 'git pull', 'python gen.py', 'cat a > b']) {
      expect(commandWrites(command, ROOT).mayWrite, command).toBe(true);
    }
  });
});

describe('filesNamed', () => {
  const kept = (command: string, modified: number | null, extra: Partial<TerminalChatItem> = {}) =>
    filesNamed(actor(run(command, 10, extra), says(15))).filter((named) => stillShows(named, modified === null ? null : at(modified))).map((named) => named.path);
  it('keeps what the files now bear out, in their own spelling', () => {
    expect(kept('echo hi > src/App.tsx', 500)).toEqual([`${ROOT}/src/App.tsx`]);
    expect(kept('echo hi > src/App.tsx', 2)).toEqual([]);
    expect(kept('echo hi > src/App.tsx', null)).toEqual([]);
    expect(kept('echo hi > src/App.tsx', 500, { toolStatus: 'error' })).toEqual([]);
    expect(kept('rm src/Old.ts', null)).toEqual([`${ROOT}/src/Old.ts`]);
    expect(kept('npm install', 500)).toEqual([]);
    // Only quoted in a script: it has to have changed while that ran.
    const script = `python -c "open('src/A.ts', 'w').write('x')"`.replace(/"/g, '');
    expect(kept(script, 12)).toContain(`${ROOT}/src/A.ts`);
    expect(kept(script, 500)).toEqual([]);
  });
});

describe('unreportedFiles', () => {
  it('shows an ignored folder once, and what a command named in it by itself', () => {
    const inDist = { folder: 'dist/' };
    const found = unreportedFiles(ROOT, [changed('dist/a.js', 11, inDist), changed('dist/b.js', 11, inDist), changed('dist/c.js', 11, inDist), changed('node_modules/', 11, { folder: 'node_modules/', count: 900 })],
      START, actor(run('npm install && echo x > dist/c.js'), says(15)), []);
    expect(found.map(({ file, owner }) => [file.path, file.count, owner])).toEqual([['dist/', 2, 'unclear'], ['dist/c.js', undefined, 'command'], ['node_modules/', 900, 'command']]);
  });
  it('credits a command that names the file and was running when it changed', () => {
    expect(owners([changed('src/a.ts'), changed('src/gone.ts', null)], [run('echo x > src/a.ts; rm src/gone.ts'), says(15)]))
      .toEqual({ 'src/a.ts': 'command', 'src/gone.ts': 'command' });
  });
  it.each([
    'bash -lc "echo hi > src/a.ts"',
    String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command 'Set-Content -Path src\a.ts -Value hi'`,
    JSON.stringify({ command: ['bash', '-lc', 'echo hi > src/a.ts'] }),
  ])('reads a command run through a shell: %s', (command) => {
    expect(owners([changed('src/a.ts')], [run(command), says(15)])).toEqual({ 'src/a.ts': 'command' });
  });
  it('labels a change a command may have made without naming it', () => {
    expect(owners([changed('src/out.ts')], [run('npm run gen'), says(15)])).toEqual({ 'src/out.ts': 'unclear' });
  });
  it('leaves out what changed while this agent ran nothing', () => {
    expect(owners([changed('src/a.ts', 60)], [run('npm install'), says(15)])).toEqual({});
    expect(owners([changed('src/a.ts')], [run('cat src/a.ts'), says(15)])).toEqual({});
    expect(owners([changed('src/a.ts')], [says(15)])).toEqual({});
  });
  it('keeps watching a command left in the background', () => {
    expect(owners([changed('src/a.ts', 60)], [run('npm run dev', 10, { toolData: { run_in_background: true } }), says(15)])).toEqual({ 'src/a.ts': 'unclear' });
  });
  it('does not repeat an edit the agent reported', () => {
    expect(owners([changed('src/a.ts')], [edits('C:\\Users\\Some One\\app\\src\\a.ts'), run('npm install')])).toEqual({});
  });
  it("leaves out another agent's edits and named commands", () => {
    const files = [changed('src/a.ts'), changed('src/b.ts')];
    expect(owners(files, [run('npm install'), says(15)], [edits('src/a.ts')], [run("sed -i 's/a/b/' src/b.ts"), says(15)])).toEqual({});
  });
  it('is unclear when two agents both claim a file', () => {
    expect(owners([changed('src/a.ts')], [run('echo x > src/a.ts'), says(15)], [edits('src/a.ts')])).toEqual({ 'src/a.ts': 'unclear' });
  });
  it("leaves out the user's saves, and is unclear when a command wrote later", () => {
    expect(owners([changed('src/a.ts', 11, { appWriteMs: at(11) })], [run('npm install'), says(15)])).toEqual({});
    expect(owners([changed('src/a.ts', 11, { appWriteMs: at(5) })], [run('echo x > src/a.ts'), says(15)])).toEqual({ 'src/a.ts': 'unclear' });
  });
});
