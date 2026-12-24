import { invoke } from '@tauri-apps/api/core';
import { FILE_MENTION_EXTENSIONS } from './technical-transcript';

/**
 * Wispr Flow-style `@filename` resolution for dictated composer text.
 *
 * When a user dictates "@settings modal.tsx", "@[README.md]", "at config.json",
 * or "at the file voice input", we match the spoken reference against the
 * active project's real file tree (`chat_list_files`) and format it in
 * Spacron's native composer mention syntax:
 *   - `@relative/path.ext` when there are no spaces
 *   - `@"relative/path with spaces.ext"` when the path contains spaces
 *
 * Never runs on raw terminal commands. Never mutates email addresses
 * (`name@example.com`), numeric literals (`at 5.30`), or ordinary English
 * phrases without a file extension or explicit file cue.
 */

const EXT_PATTERN = FILE_MENTION_EXTENSIONS.join('|');

const TRAILING_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'because', 'but', 'by', 'for', 'from',
  'if', 'in', 'into', 'is', 'it', 'of', 'on', 'or', 'please', 'so', 'that',
  'the', 'then', 'this', 'to', 'was', 'were', 'when', 'where', 'which', 'with',
]);

export type FileMentionMatch = {
  /** Character offset in `text` where the spoken mention starts. */
  start: number;
  /** Character offset in `text` immediately after the spoken mention. */
  end: number;
  /** The exact raw text matched in `text`. */
  raw: string;
  /** The extracted spoken filename or path (without `@`, `at`, or brackets). */
  query: string;
  /** Whether an extension was explicitly present in the spoken reference. */
  hasExtension: boolean;
  /** Whether the user literally used `@` or `@[...]`. */
  hadAtSymbol: boolean;
};

/** Format a resolved project-relative path using Spacron's `@` mention syntax. */
export function formatFileMention(path: string): string {
  const clean = path.trim().replace(/\\/g, '/');
  if (!clean) return '';
  return /\s/.test(clean) ? `@"${clean}"` : `@${clean}`;
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[\s_\-.\\/]+/g, '');
}

function basenameOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function splitExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

function trimAtClauseBoundary(phrase: string): string {
  const parts = phrase.trim().split(/\s+/);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0 && TRAILING_STOP_WORDS.has(parts[i].toLowerCase())) break;
    kept.push(parts[i]);
  }
  return kept.join(' ');
}

function cleanQuery(raw: string): string {
  return raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/\s+/g, ' ');
}

/**
 * Derive a compact search term for `chat_list_files` from a spoken filename
 * or path (e.g. `"settings modal.tsx"` -> `"settingsmodal"` or `"settings"`).
 */
export function fileSearchQueriesFor(spoken: string): string[] {
  const cleaned = cleanQuery(spoken);
  if (!cleaned) return [];
  const base = basenameOf(cleaned);
  const { stem } = splitExt(base);
  const words = stem.split(/[\s_\-.]+/).filter((w) => w.length >= 2);
  const queries: string[] = [];
  const compact = base.replace(/\s+/g, '');
  if (compact && !/\s/.test(compact)) queries.push(compact);
  if (stem && stem !== compact) queries.push(stem.replace(/\s+/g, ''));
  if (words.length > 0) {
    const longest = [...words].sort((a, b) => b.length - a.length)[0];
    queries.push(longest);
  }
  return [...new Set(queries.filter((q) => q.length >= 2))].slice(0, 3);
}

/**
 * Extract spoken/typed `@filename` references from `text`.
 *
 * Matches:
 * 1. Bracketed `@[filename]` or `@[path/to/my doc.docx]`
 * 2. `@filename.ext` or `@multi word.ext` or `@path/to/file.ext` or `@Symbol`
 * 3. Spoken `at <filename>.<ext>` or `at <multi word>.<ext>` (e.g. `"at read me.md"`, `"at my report.docx"`)
 * 4. Explicit file cue: `at the file <name>`, `at file <name>`, `tag the file <name>`, `mention the file <name>`
 */
export function extractFileMentionCandidates(text: string): FileMentionMatch[] {
  if (!text) return [];
  const matches: FileMentionMatch[] = [];
  const occupied: Array<[number, number]> = [];

  const overlaps = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  const push = (m: FileMentionMatch) => {
    if (!m.query || overlaps(m.start, m.end)) return;
    occupied.push([m.start, m.end]);
    matches.push(m);
  };

  // 1. Explicit `@[...]` syntax (e.g. `@[README.md]`, `@[docs/my report.docx]`).
  const bracketRe = /(^|[\s("'`])@\[([^\]\r\n]+)\]/g;
  for (const m of text.matchAll(bracketRe)) {
    const lead = m[1] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const raw = m[0].slice(lead.length);
    const query = cleanQuery(m[2] ?? '');
    const ext = splitExt(basenameOf(query)).ext;
    push({
      start,
      end: start + raw.length,
      raw,
      query,
      hasExtension: FILE_MENTION_EXTENSIONS.includes(ext as (typeof FILE_MENTION_EXTENSIONS)[number]),
      hadAtSymbol: true,
    });
  }

  // 2. `@<multi word or path>.<ext>` or `@<single token>` (not inside an email).
  const atExtRe = new RegExp(
    `(^|[\\s("'\`])@([A-Za-z0-9_./\\\\-]+(?:[ \\t]+[A-Za-z0-9_.-]+){0,3}\\.(?:${EXT_PATTERN}))(?=[.,;:!?)]*(?:\\s|$))`,
    'gi',
  );
  for (const m of text.matchAll(atExtRe)) {
    const lead = m[1] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const raw = m[0].slice(lead.length);
    push({
      start,
      end: start + raw.length,
      raw,
      query: cleanQuery(m[2] ?? ''),
      hasExtension: true,
      hadAtSymbol: true,
    });
  }

  const atSingleRe = /(^|[\s("'`])@([A-Za-z0-9_./\\-]{2,})(?=[.,;:!?)]*(?:\s|$))/g;
  for (const m of text.matchAll(atSingleRe)) {
    const lead = m[1] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const raw = m[0].slice(lead.length);
    const query = cleanQuery(m[2] ?? '');
    const ext = splitExt(basenameOf(query)).ext;
    push({
      start,
      end: start + raw.length,
      raw,
      query,
      hasExtension: FILE_MENTION_EXTENSIONS.includes(ext as (typeof FILE_MENTION_EXTENSIONS)[number]),
      hadAtSymbol: true,
    });
  }

  // 3. Spoken `at [the file] <name>.<ext>` (up to 3 words before the extension).
  const spokenAtExtRe = new RegExp(
    `(^|[\\s("'\`])(?:at|tag|mention)\\s+(?:(?:the\\s+)?file\\s+)?([A-Za-z0-9_./\\\\-]+(?:[ \\t]+[A-Za-z0-9_.-]+){0,3}\\.(?:${EXT_PATTERN}))(?=[.,;:!?)]*(?:\\s|$))`,
    'gi',
  );
  for (const m of text.matchAll(spokenAtExtRe)) {
    const lead = m[1] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const raw = m[0].slice(lead.length);
    push({
      start,
      end: start + raw.length,
      raw,
      query: cleanQuery(m[2] ?? ''),
      hasExtension: true,
      hadAtSymbol: false,
    });
  }

  // 4. Explicit file cue without extension: `at the file <name>`, `tag the file <name>`.
  const spokenCueRe = /(^|[\s("'`])(?:at|tag|mention)\s+(?:the\s+)?file\s+([A-Za-z0-9_./\\-]+(?:[ \t]+[A-Za-z0-9_-]+){0,3})(?=[.,;:!?)]*(?:\s|$))/gi;
  for (const m of text.matchAll(spokenCueRe)) {
    const lead = m[1] ?? '';
    const start = (m.index ?? 0) + lead.length;
    const fullRaw = m[0].slice(lead.length);
    const trimmedQuery = trimAtClauseBoundary(m[2] ?? '');
    if (!trimmedQuery) continue;
    const offsetInRaw = fullRaw.toLowerCase().lastIndexOf(trimmedQuery.toLowerCase());
    const end = offsetInRaw >= 0
      ? start + offsetInRaw + trimmedQuery.length
      : start + fullRaw.length;
    const raw = text.slice(start, end);
    const ext = splitExt(basenameOf(trimmedQuery)).ext;
    push({
      start,
      end,
      raw,
      query: cleanQuery(trimmedQuery),
      hasExtension: FILE_MENTION_EXTENSIONS.includes(ext as (typeof FILE_MENTION_EXTENSIONS)[number]),
      hadAtSymbol: false,
    });
  }

  return matches.sort((a, b) => a.start - b.start);
}

/**
 * Pick the single best matching project file for a spoken filename/path.
 * Returns `null` when nothing matches or when two files tie equally at the
 * same rank (never guess between unrelated ambiguous files).
 */
export function pickBestFileMatch(spoken: string, files: string[]): string | null {
  const query = cleanQuery(spoken);
  if (!query || files.length === 0) return null;

  const queryLower = query.toLowerCase();
  const queryBase = basenameOf(queryLower);
  const queryParts = splitExt(queryBase);
  const queryNormFull = normalizeToken(queryLower);
  const queryNormBase = normalizeToken(queryBase);
  const queryNormStem = normalizeToken(queryParts.stem);
  const wantsDir = queryLower.includes('/');

  type Scored = { path: string; rank: number; depth: number; len: number };
  const scored: Scored[] = [];

  for (const rawPath of files) {
    const path = rawPath.replace(/\\/g, '/');
    if (!path || path.endsWith('/')) continue;
    const pathLower = path.toLowerCase();
    const baseLower = basenameOf(pathLower);
    const parts = splitExt(baseLower);

    // If the user explicitly gave an extension, require it to match.
    if (queryParts.ext && parts.ext !== queryParts.ext) continue;

    let rank = -1;
    if (pathLower === queryLower) {
      rank = 0;
    } else if (wantsDir && normalizeToken(pathLower) === queryNormFull) {
      rank = 1;
    } else if (baseLower === queryBase) {
      rank = 2;
    } else if (queryParts.ext && normalizeToken(baseLower) === queryNormBase) {
      rank = 3;
    } else if (!queryParts.ext && parts.stem === queryParts.stem) {
      rank = 4;
    } else if (!queryParts.ext && normalizeToken(parts.stem) === queryNormStem) {
      rank = 5;
    } else if (wantsDir && pathLower.endsWith(`/${queryLower}`)) {
      rank = 6;
    } else {
      continue;
    }

    scored.push({
      path,
      rank,
      depth: path.split('/').length - 1,
      len: path.length,
    });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.len - b.len);

  // Ambiguity guard: two different files tied at the exact same best rank & depth.
  if (
    scored.length > 1 &&
    scored[1].rank === scored[0].rank &&
    scored[1].depth === scored[0].depth &&
    scored[0].rank >= 3
  ) {
    return null;
  }

  return scored[0].path;
}

/**
 * Pure mention resolver given an already-fetched list of project files.
 *
 * When a spoken mention matches a project file, it becomes `@relative/path`
 * (or `@"path with spaces"`). When no project file matches:
 *   - `@[filename]` / `@filename` is still cleanly framed without brackets.
 *   - `at <filename>.<ext>` is framed as `@<filename>.<ext>` (so explicit
 *     spoken file tags work even outside a project).
 *   - `at the file <name>` without a real file match is left untouched.
 */
export function resolveFileMentions(text: string, files: string[]): string {
  const candidates = extractFileMentionCandidates(text);
  if (candidates.length === 0) return text;

  let out = '';
  let cursor = 0;

  for (const candidate of candidates) {
    const matched = pickBestFileMatch(candidate.query, files);
    let replacement: string | null = null;
    if (matched) {
      replacement = formatFileMention(matched);
    } else if (candidate.hadAtSymbol || candidate.hasExtension) {
      replacement = formatFileMention(candidate.query);
    }
    if (!replacement) continue;
    out += text.slice(cursor, candidate.start) + replacement;
    cursor = candidate.end;
  }

  if (cursor === 0) return text;
  return out + text.slice(cursor);
}

export type FileLister = (root: string, query: string) => Promise<string[]>;

const defaultListFiles: FileLister = (root, query) =>
  invoke<string[]>('chat_list_files', { root, query, limit: 60 });

/**
 * Resolve spoken/typed `@filename` references in `text` against the active
 * project's files via `chat_list_files`. Queries only when a file mention is
 * actually detected, and degrades safely to formatting-only if lookup fails.
 */
export async function resolveProjectFileMentions(
  text: string,
  root: string | null | undefined,
  listFiles: FileLister = defaultListFiles,
): Promise<string> {
  const candidates = extractFileMentionCandidates(text);
  if (candidates.length === 0) return text;

  if (!root) return resolveFileMentions(text, []);

  const queries = new Set<string>();
  for (const candidate of candidates) {
    for (const q of fileSearchQueriesFor(candidate.query)) {
      queries.add(q);
    }
  }

  if (queries.size === 0) return resolveFileMentions(text, []);

  const discovered = new Set<string>();
  await Promise.all(
    [...queries].map(async (query) => {
      try {
        const result = await listFiles(root, query);
        if (Array.isArray(result)) {
          for (const path of result) {
            if (typeof path === 'string' && path) discovered.add(path);
          }
        }
      } catch {
        // Offline / mock / invalid root: still frame explicit mentions cleanly.
      }
    }),
  );

  return resolveFileMentions(text, [...discovered]);
}
