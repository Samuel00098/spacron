/**
 * Who changed a file during an agent's turn. Agents report their edits, not
 * what their commands wrote, and several agents and the user share one folder.
 * A change is credited to a command only when that command names the file, looks
 * like it writes, and was running when the file changed. Anything known to be
 * someone else's is left out, and the rest is `unclear`.
 */
import { fileChangesFor, isCommandTool, toolCategory, type DiffLine } from './terminal-chat-rich';
import type { TerminalChatItem } from './terminal-chat';

/** One changed file, as `turn_files_end` returns it. */
export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  modifiedMs: number | null;
  /** When the user last saved it, in Spacron or an editor that keeps a save history. */
  appWriteMs: number | null;
  /** The folder git ignores that it is in, ending in a slash. */
  folder?: string;
  /** Set when this stands for a whole ignored folder: how many files changed in it. */
  count?: number;
  lines: DiffLine[];
}

export type FileOwner = 'command' | 'unclear';

/** An agent working in the folder, with what it did during the turn. */
export interface TurnActor {
  cwd: string;
  items: TerminalChatItem[];
}

/** Clocks: a tool's reported start and a file's write time come from different places. */
const SLACK_MS = 2_000;

const isWindowsPath = (path: string) => /^[a-z]:/i.test(path);

/** A whole path with forward slashes and no dots. */
function wholePath(base: string, path: string): string {
  let text = path.trim().replace(/^file:\/\/(?=\/)/, '').replace(/\\/g, '/').replace(/^\/([a-z]:)/i, '$1');
  const windows = isWindowsPath(base) || isWindowsPath(text);
  if (windows) text = text.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?=\/)/i, '$1:');
  const whole = /^(?:[a-z]:|\/)/i.test(text) ? text : `${base.replace(/\\/g, '/')}/${text}`;
  const parts: string[] = [];
  for (const part of whole.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const joined = parts.join('/');
  return windows ? joined : `/${joined}`;
}

/** One spelling for a path, to compare it by. */
export function pathKey(base: string, path: string): string {
  const whole = wholePath(base, path);
  return isWindowsPath(whole) ? whole.toLowerCase() : whole;
}

// ---------------------------------------------------------------------------
// What a command line writes
// ---------------------------------------------------------------------------

type Word = { text: string; redirect: boolean };

/** Split a command line into its parts, keeping quoted words whole. */
function segments(command: string): Word[][] {
  const out: Word[][] = [[]];
  let word: string | null = null;
  let redirect = false;
  const push = () => {
    if (word !== null) {
      out[out.length - 1].push({ text: word, redirect });
      redirect = false;
    }
    word = null;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (char === '"' || char === "'") {
      const end = command.indexOf(char, i + 1);
      const stop = end < 0 ? command.length : end;
      word = (word ?? '') + command.slice(i + 1, stop);
      i = stop;
    } else if (char === '\\' && /[\s"']/.test(command[i + 1] ?? '')) {
      if (command[i + 1] !== '\n') word = (word ?? '') + command[i + 1];
      i += 1;
    } else if (char === '>') {
      if (/^(?:\d|\*)$/.test(word ?? '')) word = null;
      push();
      while (command[i + 1] === '>' || command[i + 1] === '|') i += 1;
      // `2>&1` points at a stream, not a file.
      if (command[i + 1] === '&') { i += 1; while (/\d|-/.test(command[i + 1] ?? '')) i += 1; } else redirect = true;
    } else if (/[;|&\n(){}]/.test(char)) {
      push();
      redirect = false;
      if (out[out.length - 1].length) out.push([]);
    } else if (/[\s,<]/.test(char)) push();
    else word = (word ?? '') + char;
  }
  push();
  return out.filter((words) => words.length);
}

/** `bash -lc "…"` and `powershell -Command "…"` run the line inside the quotes. */
function unwrapShell(command: string): string {
  const match = /^\s*(?:"[^"]*?|'[^']*?|[^\s"']*?)\b(?:bash|zsh|sh|pwsh|powershell|cmd)(?:\.exe)?["']?\s+(?:[-/][\w-]+\s+)*(["'])([\s\S]*)\1\s*$/i.exec(command);
  return match ? match[2] : command;
}

function commandLine(item: TerminalChatItem): { text: string; cwd: string | null; background: boolean } {
  let data = item.toolData && typeof item.toolData === 'object' ? item.toolData as Record<string, unknown> : null;
  const input = item.toolInput ?? '';
  if (input.trimStart().startsWith('{')) {
    try { data = { ...JSON.parse(input) as Record<string, unknown>, ...data }; } catch { /* Clipped input: use it as text. */ }
  }
  const raw = data?.command ?? data?.cmd ?? data?.script ?? input;
  const text = Array.isArray(raw)
    ? (/^[-/]/.test(String(raw[1] ?? '')) ? String(raw[raw.length - 1]) : raw.map((part) => `"${String(part)}"`).join(' '))
    : typeof raw === 'string' ? raw : input;
  const cwd = data?.cwd ?? data?.workdir ?? data?.working_directory;
  const line = unwrapShell(text);
  return {
    text: line,
    cwd: typeof cwd === 'string' && cwd ? cwd : null,
    background: data?.run_in_background === true || data?.is_background === true
      || /(?:^|[^&>])&\s*(?:$|\n)|\bnohup\b|\bStart-(?:Process|Job)\b/i.test(line),
  };
}

const PREFIXES = new Set(['sudo', 'env', 'npx', 'pnpm', 'yarn', 'bunx', 'bun', 'uvx', 'uv', 'exec', 'run', 'dlx', 'time', 'command', 'xargs', 'then', 'do', 'else', 'if']);
const TOUCHES_ALL = new Set(['rm', 'del', 'erase', 'rmdir', 'rd', 'unlink', 'touch', 'truncate', 'tee', 'mv', 'move', 'ren', 'rename',
  'remove-item', 'ri', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'new-item', 'ni', 'clear-content', 'move-item', 'mi', 'rename-item', 'tee-object',
  'rustfmt', 'dos2unix', 'unix2dos']);
const COPIES = new Set(['cp', 'copy', 'copy-item', 'cpi', 'install']);
const TAKES_FOLDERS = new Set(['rm', 'del', 'rmdir', 'rd', 'remove-item', 'ri', 'mv', 'move', 'move-item', 'mi']);
const FORMATTERS: Record<string, RegExp> = {
  sed: /^(?:-[a-z]*i|--in-place)/i, perl: /^-[a-z]*i/i, prettier: /^(?:-w|--write)$/, eslint: /^--fix$/, stylelint: /^--fix$/,
  biome: /^(?:--write|--apply|--fix)/, gofmt: /^-w$/, goimports: /^-w$/, 'clang-format': /^-i/, ruff: /^(?:format|--fix)$/,
};
const SCRIPTS = /^(?:python[\d.]*|py|node|deno|ruby|php|tsx|ts-node|perl)$/;
const SCRIPT_WRITES = /write_text|write_bytes|writeFile|appendFile|\.write\(|open\([^)]*,\s*(?:mode\s*=\s*)?['"][wax+]|unlink|os\.(?:remove|rename|replace)|shutil\.|renameSync|rmSync|copyFile/;
/** .NET calls PowerShell scripts write with. */
const DOTNET_WRITES = /\[(?:System\.)?IO\.File\]::(?:Write|Append|Delete|Move|Copy)/i;
const READS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'type', 'bat', 'rg', 'grep', 'egrep', 'findstr', 'ls', 'dir', 'tree', 'find', 'fd', 'pwd', 'cd',
  'echo', 'printf', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'awk', 'sed', 'which', 'where', 'sleep', 'true', 'test', 'stat', 'file', 'diff', 'cmp', 'date', 'whoami',
  'get-content', 'gc', 'select-string', 'sls', 'get-childitem', 'gci', 'set-location', 'push-location', 'pop-location', 'pushd', 'popd', 'test-path', 'resolve-path',
  'select-object', 'where-object', 'measure-object', 'format-table', 'format-list', 'out-string', 'write-output', 'write-host', 'get-item', 'get-command', 'start-sleep']);
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'blame', 'ls-files', 'grep', 'remote', 'config', 'add', 'commit', 'push', 'fetch', 'describe', 'cat-file', 'ls-tree', 'shortlog', 'reflog']);

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const INSTALLS = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'dedupe', 'prune']);
const INSTALL_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const CARGO_BUILDS = new Set(['build', 'b', 'check', 'c', 'test', 't', 'run', 'r', 'clippy', 'doc', 'bench', 'clean', 'nextest']);

const toolName = (word: string) => word.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase();

/** What a package manager or cargo writes without naming it. */
function toolOutput(words: string[]): { folder: string; files: string[] } | null {
  const plain = [...words];
  while (plain.length && (/^\w+=/.test(plain[0]) || ['sudo', 'env', 'time', 'command', 'exec'].includes(plain[0]))) plain.shift();
  const tool = toolName(plain[0] ?? '');
  const action = plain.slice(1).find((word) => !/^[-+]/.test(word)) ?? '';
  if (tool === 'cargo') return CARGO_BUILDS.has(action) ? { folder: 'target', files: ['Cargo.lock'] } : null;
  if (!PACKAGE_MANAGERS.has(tool) || plain.some((word) => word === '-g' || word === '--global')) return null;
  return INSTALLS.has(action) || (tool === 'yarn' && !action) ? { folder: 'node_modules', files: INSTALL_FILES } : null;
}

/**
 * How sure it is that a command wrote a path it names: `move` keeps the file's
 * old time, and `quoted` is only a path inside a script that writes something.
 */
type How = 'write' | 'move' | 'delete' | 'quoted';

export interface CommandWrites {
  /** Whether the command could have changed files at all. */
  mayWrite: boolean;
  names: (key: string) => boolean;
  /** The single files it names, as whole paths. */
  paths: { path: string; how: How }[];
}

function globPattern(key: string): RegExp {
  return new RegExp(`^${key.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);
}

/** What a command line can have written, and whether it names a given file. */
export function commandWrites(command: string, cwd: string): CommandWrites {
  const files = new Set<string>();
  const folders: string[] = [];
  const patterns: RegExp[] = [];
  const paths: { path: string; how: How }[] = [];
  let base = cwd;
  let mayWrite = false;
  const add = (word: string, folder = false, how: How | null = 'write') => {
    if (!word || word.startsWith('-') || /[$`]/.test(word)) return;
    const key = pathKey(base, word);
    if (/[*?]/.test(word)) patterns.push(globPattern(key));
    else {
      files.add(key);
      if (how) paths.push({ path: wholePath(base, word), how });
      // Never the folder the command runs in, or one above it.
      if (folder && !`${pathKey(base, '.')}/`.startsWith(`${key}/`)) folders.push(`${key}/`);
    }
  };
  // What a here-document holds is text, not commands.
  const line = command.replace(/<<-?\s*(['"]?)([\w-]+)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|$)|$)/g, ' $3\n');
  for (const words of segments(line)) {
    for (const word of words) if (word.redirect) { if (!/^(?:\/dev\/|nul$|\$null$)/i.test(word.text)) { mayWrite = true; add(word.text); } }
    const plain = words.filter((word) => !word.redirect).map((word) => word.text);
    const output = toolOutput(plain);
    if (output) {
      mayWrite = true;
      add(output.folder, true, null);
      for (const file of output.files) add(file, false, null);
      continue;
    }
    while (plain.length && (PREFIXES.has(plain[0].toLowerCase()) || /^\w+=/.test(plain[0]))) plain.shift();
    if (!plain.length) continue;
    const verb = toolName(plain[0]);
    const rest = plain.slice(1);
    const args = rest.filter((word) => !word.startsWith('-'));
    if (verb === 'cd' || verb === 'set-location' || verb === 'pushd' || verb === 'push-location') {
      if (args[0]) base = wholePath(base, args[0]);
    } else if (TOUCHES_ALL.has(verb)) {
      mayWrite = true;
      const moves = /^(?:mv|move|move-item|mi)$/.test(verb);
      const how: How = moves || /^(?:ren|rename|rename-item)$/.test(verb) ? 'move' : /^(?:rm|del|erase|rmdir|rd|unlink|remove-item|ri)$/.test(verb) ? 'delete' : 'write';
      args.forEach((word, index) => add(word, TAKES_FOLDERS.has(verb), moves && index < args.length - 1 ? 'delete' : how));
      // Moving into a folder keeps the name.
      if (moves && args.length > 1) {
        for (const source of args.slice(0, -1)) add(`${args[args.length - 1]}/${source.replace(/^.*[\\/]/, '')}`, false, 'move');
      }
    } else if (COPIES.has(verb)) {
      mayWrite = true;
      const target = args[args.length - 1];
      if (args.length > 1) {
        add(target, false, 'move');
        for (const source of args.slice(0, -1)) add(`${target}/${source.replace(/^.*[\\/]/, '')}`, false, 'move');
      }
    } else if (verb === 'git') {
      // `git -C <folder>` and `-c name=value` come before the command.
      while (rest[0] === '-C' || rest[0] === '-c') rest.splice(0, 2);
      const action = rest.find((word) => !word.startsWith('-')) ?? '';
      if (!GIT_READS.has(action)) mayWrite = true;
      if (['mv', 'rm', 'restore'].includes(action)) for (const word of rest.slice(rest.indexOf(action) + 1)) add(word, action !== 'restore', action === 'rm' ? 'delete' : action === 'mv' ? 'move' : 'write');
      if (action === 'checkout' && rest.includes('--')) for (const word of rest.slice(rest.indexOf('--') + 1)) add(word);
    } else if (FORMATTERS[verb]) {
      if (rest.some((word) => FORMATTERS[verb].test(word))) { mayWrite = true; for (const word of args) add(word); }
      else if (!READS.has(verb)) mayWrite = true;
    } else if (verb === 'black' || verb === 'isort') {
      mayWrite = true;
      for (const word of args) add(word);
    } else if (SCRIPTS.test(verb)) {
      mayWrite = true;
      // An inline script that writes: the paths it quotes are the ones it works on.
      if (SCRIPT_WRITES.test(command)) for (const match of command.matchAll(/["'`]([^"'`\n]{1,400})["'`]/g)) if (/[./\\]/.test(match[1])) add(match[1].replace(/\\\\/g, '/'), false, 'quoted');
    } else if (!READS.has(verb) || (verb === 'find' && rest.some((word) => /^-(?:delete|exec)/.test(word)))) mayWrite = true;
  }
  if (DOTNET_WRITES.test(command)) {
    mayWrite = true;
    for (const match of command.matchAll(/["']([^"'\n]{1,400})["']/g)) if (/[./\\]/.test(match[1])) add(match[1], false, 'quoted');
  }
  return {
    mayWrite,
    paths,
    names: (key) => files.has(key) || folders.some((folder) => key.startsWith(folder)) || patterns.some((pattern) => pattern.test(key)),
  };
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

interface Activity { start: number; end: number; names: (key: string) => boolean; paths: CommandWrites['paths']; failed: boolean }

const itemMs = (item: TerminalChatItem): number | null => {
  const at = item.time ? Date.parse(item.time) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** What an agent reported changing, and when it ran something that may have changed more. */
function readActor({ items, cwd }: TurnActor): { reported: Set<string>; activity: Activity[] } {
  const reported = new Set<string>();
  const activity: Activity[] = [];
  items.forEach((item, index) => {
    if (item.kind !== 'tool') return;
    for (const change of fileChangesFor(item)) reported.add(pathKey(cwd, change.path));
    const command = isCommandTool(item);
    if (!command && ['read', 'search', 'listFiles', 'webSearch', 'todoList', 'fileChange'].includes(toolCategory(item))) return;
    const line = command ? commandLine(item) : null;
    const writes = line ? commandWrites(line.text, line.cwd ? pathKey(cwd, line.cwd) : cwd) : null;
    if (writes && !writes.mayWrite) return;
    // Agents report when a tool started, not when it ended. Commands can run
    // side by side, so the agent's next words are the first sure sign it did.
    const start = itemMs(item);
    const next = items.slice(index + 1).find((later) => later.kind !== 'tool' && (itemMs(later) ?? 0) > (start ?? 0));
    const open = line?.background || item.toolStatus === 'running' || !next;
    activity.push({
      start: start === null ? -Infinity : start - SLACK_MS,
      end: open || start === null ? Infinity : itemMs(next!)! + SLACK_MS,
      names: writes?.names ?? (() => false),
      paths: writes?.paths ?? [],
      failed: item.toolStatus === 'error',
    });
  });
  return { reported, activity };
}

/** A file a finished command says it wrote, and when that command ran. */
export interface NamedFile { path: string; how: How; start: number; end: number }

/** The files an agent's commands name as written, for a turn that was never compared. */
export function filesNamed(agent: TurnActor): NamedFile[] {
  return readActor(agent).activity.filter((run) => !run.failed && Number.isFinite(run.start))
    .flatMap(({ start, end, paths }) => paths.map(({ path, how }) => ({ path, how, start, end })));
}

/** Whether a named file, as it is now, bears out that the command wrote it. */
export function stillShows({ how, start, end }: NamedFile, modifiedMs: number | null): boolean {
  if (modifiedMs === null) return how === 'delete';
  if (how === 'delete') return false;
  if (how === 'move') return true;
  return modifiedMs >= start && (how === 'write' || modifiedMs <= end);
}

/** One row for an ignored folder instead of one for each file nobody can be credited with. */
function foldIgnored(found: { file: ChangedFile; owner: FileOwner }[]): { file: ChangedFile; owner: FileOwner }[] {
  const loose = (entry: { file: ChangedFile; owner: FileOwner }) => entry.owner === 'unclear' && entry.file.folder && !entry.file.count;
  const folders = new Map<string, number>();
  for (const entry of found) if (loose(entry)) folders.set(entry.file.folder!, (folders.get(entry.file.folder!) ?? 0) + 1);
  const shown = new Set<string>();
  return found.flatMap((entry) => {
    const folder = entry.file.folder ?? '';
    const count = folders.get(folder) ?? 0;
    if (!loose(entry) || count < 2) return [entry];
    if (shown.has(folder)) return [];
    shown.add(folder);
    return [{ owner: entry.owner, file: { ...entry.file, path: folder, status: 'modified' as const, count } }];
  });
}

/**
 * The changed files this agent did not report, each with its owner. Files that
 * are known not to be this agent's are dropped.
 */
export function unreportedFiles(
  root: string,
  files: ChangedFile[],
  turnStart: number,
  agent: TurnActor,
  others: TurnActor[],
): { file: ChangedFile; owner: FileOwner }[] {
  const mine = readActor(agent);
  if (!mine.activity.length) return [];
  const theirs = others.map(readActor);
  return foldIgnored(files.flatMap((file) => {
    const key = pathKey(root, file.path);
    if (mine.reported.has(key)) return [];
    // A deleted file has no time, and a moved one keeps the time it had.
    const at = file.modifiedMs !== null && file.modifiedMs >= turnStart - SLACK_MS ? file.modifiedMs : null;
    const during = ({ start, end }: Activity) => at === null || (at >= start && at <= end);
    const savedByUser = file.appWriteMs !== null && file.appWriteMs >= turnStart - SLACK_MS;
    if (savedByUser && at !== null && Math.abs(at - file.appWriteMs!) <= SLACK_MS) return [];
    const named = mine.activity.some((run) => during(run) && run.names(key));
    const claimed = theirs.some((other) => other.reported.has(key) || other.activity.some((run) => during(run) && run.names(key)));
    if (named) return [{ file, owner: claimed || savedByUser ? 'unclear' as const : 'command' as const }];
    if (claimed || !mine.activity.some(during)) return [];
    return [{ file, owner: 'unclear' as const }];
  }));
}
