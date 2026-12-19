/**
 * Local incremental project map: files, language, import/dependency edges and
 * package manifests. Everything is parsed on this machine from project files;
 * no model or network call is made while indexing. Text explanations are
 * generated deterministically and only when the user asks for one.
 */
import { backendInvoke } from '$lib/services/backend';
import {
  extensionOf,
  joinPath,
  listProjectTree,
  type ProjectTreeFile,
} from '$lib/services/time-machine';

export const PROJECT_MAP_KEY = 'project-map.json';
export const PROJECT_MAP_VERSION = 1 as const;
export const PROJECT_MAP_MAX_FILE_BYTES = 512 * 1024;
export const PROJECT_MAP_MAX_FILES = 6000;

export type ProjectLanguage =
  | 'ts'
  | 'tsx'
  | 'js'
  | 'jsx'
  | 'svelte'
  | 'vue'
  | 'py'
  | 'rs'
  | 'go'
  | 'css'
  | 'json'
  | 'toml'
  | 'md'
  | 'other';

export interface ProjectMapFileEntry {
  path: string;
  size: number;
  modified: string;
  language: ProjectLanguage;
  /** Raw import specifiers as written in the file. */
  imports: string[];
  /** Relative imports resolved to project file paths. */
  localDependencies: string[];
  /** Bare package imports (without subpath) or external modules. */
  externalDependencies: string[];
}

export interface ProjectMapManifest {
  path: string;
  kind: 'npm' | 'cargo' | 'python' | 'go';
  name?: string;
  dependencies: string[];
}

export interface ProjectMapStats {
  fileCount: number;
  indexedBytes: number;
  reusedFiles: number;
  parsedFiles: number;
  skippedLargeFiles: number;
  languages: Record<string, number>;
}

export interface ProjectMapIndex {
  version: typeof PROJECT_MAP_VERSION;
  generatedAt: number;
  files: ProjectMapFileEntry[];
  manifests: ProjectMapManifest[];
  externalPackages: string[];
  stats: ProjectMapStats;
}

const SOURCE_LANGUAGES: Record<string, ProjectLanguage> = {
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  svelte: 'svelte',
  vue: 'vue',
  py: 'py',
  rs: 'rs',
  go: 'go',
  css: 'css',
  scss: 'css',
  less: 'css',
  json: 'json',
  toml: 'toml',
  md: 'md',
  mdx: 'md',
};

const INDEXABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...Object.keys(SOURCE_LANGUAGES),
  'html',
  'htm',
  'yaml',
  'yml',
  'sh',
  'sql',
  'txt',
]);

const RESOLVE_EXTENSIONS = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.svelte',
  '.vue',
  '.json',
  '.css',
];

const LOCK_FILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
]);

export function languageForPath(path: string): ProjectLanguage {
  return SOURCE_LANGUAGES[extensionOf(path)] ?? 'other';
}

export function isIndexablePath(path: string): boolean {
  const name = path.split('/').pop() ?? path;
  if (LOCK_FILES.has(name.toLowerCase())) return false;
  if (/\.min\.(js|css)$/i.test(name)) return false;
  const ext = extensionOf(path);
  if (INDEXABLE_EXTENSIONS.has(ext)) return true;
  // Manifests without a useful extension.
  return name === 'Dockerfile' || name === 'Makefile' || name === 'Procfile';
}

/** Extract raw import specifiers from source text. Line-oriented and dependency-free. */
export function parseImportSpecifiers(path: string, content: string): string[] {
  const language = languageForPath(path);
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    const spec = value?.trim();
    if (spec) found.add(spec);
  };

  if (
    language === 'ts' ||
    language === 'tsx' ||
    language === 'js' ||
    language === 'jsx' ||
    language === 'svelte' ||
    language === 'vue'
  ) {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      let match = trimmed.match(/^(?:import|export)\b[^'"]*\bfrom\s*['"]([^'"]+)['"]/);
      if (match) add(match[1]);
      match = trimmed.match(/^import\s+['"]([^'"]+)['"]/);
      if (match) add(match[1]);
      match = trimmed.match(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      if (match) add(match[1]);
      match = trimmed.match(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      if (match) add(match[1]);
    }
  } else if (language === 'py') {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      let match = trimmed.match(/^from\s+([.\w]+)\s+import\b/);
      if (match) {
        add(match[1]);
        continue;
      }
      match = trimmed.match(/^import\s+(.+)$/);
      if (match) {
        for (const part of match[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/)[0]?.trim();
          if (name) add(name);
        }
      }
    }
  } else if (language === 'rs') {
    for (const line of content.split(/\r?\n/)) {
      const match = line.trim().match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (match) add(match[1].trim());
    }
  } else if (language === 'go') {
    const block = content.match(/import\s*\(([\s\S]*?)\)/);
    const lines = block ? block[1].split(/\r?\n/) : content.split(/\r?\n/);
    for (const line of lines) {
      const match = line.trim().match(/^(?:import\s+)?(?:[\w.]+\s+)?"([^"]+)"/);
      if (match) add(match[1]);
    }
  } else if (language === 'css') {
    for (const match of content.matchAll(/@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g)) {
      add(match[1]);
    }
  }

  return Array.from(found).sort();
}

function normalizePosix(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

/** Resolve a relative import against the file that imported it. */
export function resolveLocalImport(fromPath: string, specifier: string, files: ReadonlySet<string>): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const base = normalizePosix(`${dir}/${specifier}`);
  if (!base) return null;
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${base}${ext}`;
    if (files.has(candidate)) return candidate;
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    if (!ext) continue;
    const candidate = `${base}/index${ext}`;
    if (files.has(candidate)) return candidate;
  }
  // Keep a normalized relative path even when the target isn't indexed (e.g.
  // generated asset) only if it already has an extension.
  if (base.includes('.')) return base;
  return null;
}

/** Package name from a bare import (or Rust/Python module), or null when local/URL. */
export function packageNameForSpecifier(specifier: string, language: ProjectLanguage): string | null {
  const spec = specifier.trim();
  if (!spec) return null;
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:') || spec.startsWith('http:') || spec.startsWith('https:')) {
    return null;
  }
  if (language === 'py') {
    if (spec.startsWith('.')) return null;
    return spec.split('.')[0] || null;
  }
  if (language === 'rs') {
    const first = spec.split('::')[0]?.trim();
    if (!first || first === 'crate' || first === 'self' || first === 'super' || first === 'std' || first === 'core' || first === 'alloc') {
      return null;
    }
    return first;
  }
  if (language === 'go') {
    if (spec.includes('.')) return spec;
    return spec.split('/')[0] || null;
  }
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split('/')[0] || null;
}

function parseJsonManifest(path: string, content: string): ProjectMapManifest | null {
  const name = path.split('/').pop()?.toLowerCase();
  if (!name?.endsWith('.json')) return null;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const isPackage = name === 'package.json';
    if (!isPackage) return null;
    const deps = new Set<string>();
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const group = parsed[field];
      if (group && typeof group === 'object') {
        for (const dep of Object.keys(group as Record<string, unknown>)) deps.add(dep);
      }
    }
    return {
      path,
      kind: 'npm',
      ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
      dependencies: Array.from(deps).sort(),
    };
  } catch {
    return null;
  }
}

function extractQuotedDeps(raw: string): string[] {
  const out: string[] = [];
  for (const match of raw.matchAll(/["']([A-Za-z0-9_.@/-]+)(?:\[[^\]]*\])?[^"']*["']/g)) {
    const name = match[1]?.trim();
    if (name) out.push(name);
  }
  return out;
}

function extractTomlDeps(content: string): string[] {
  const deps = new Set<string>();
  let section = '';
  let collectingProjectDeps = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (collectingProjectDeps) {
      for (const name of extractQuotedDeps(line)) deps.add(name);
      if (line.includes(']')) collectingProjectDeps = false;
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1].trim();
      continue;
    }
    // PEP 621 inline array: [project] dependencies = ["a>=1", "b"]
    if (section === 'project' && /^dependencies\s*=\s*\[/.test(line)) {
      for (const name of extractQuotedDeps(line)) deps.add(name);
      if (!line.includes(']')) collectingProjectDeps = true;
      continue;
    }
    if (/(?:^|\.)(dependencies|dev-dependencies)$/.test(section)) {
      const match = line.match(/^([A-Za-z0-9_-]+)\s*=/);
      if (match) deps.add(match[1]);
      const quoted = line.match(/^["']([A-Za-z0-9_-]+)["']\s*=/);
      if (quoted) deps.add(quoted[1]);
    }
  }
  return Array.from(deps).sort();
}

function parseManifest(path: string, content: string): ProjectMapManifest | null {
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  if (name === 'package.json') return parseJsonManifest(path, content);
  if (name === 'cargo.toml') {
    return { path, kind: 'cargo', dependencies: extractTomlDeps(content) };
  }
  if (name === 'requirements.txt') {
    const deps = new Set<string>();
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('-')) continue;
      const match = line.match(/^([A-Za-z0-9_.-]+)/);
      if (match) deps.add(match[1]);
    }
    return { path, kind: 'python', dependencies: Array.from(deps).sort() };
  }
  if (name === 'pyproject.toml') {
    return { path, kind: 'python', dependencies: extractTomlDeps(content) };
  }
  if (name === 'go.mod') {
    const deps = new Set<string>();
    for (const raw of content.split(/\r?\n/)) {
      const match = raw.trim().match(/^(\S+)\s+v[\w.+-]+/);
      if (match) deps.add(match[1]);
    }
    return { path, kind: 'go', dependencies: Array.from(deps).sort() };
  }
  return null;
}

function manifestNameOf(path: string): string | null {
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  return name === 'package.json' ||
    name === 'cargo.toml' ||
    name === 'requirements.txt' ||
    name === 'pyproject.toml' ||
    name === 'go.mod'
    ? path
    : null;
}

export function parseProjectMap(raw: string | null): ProjectMapIndex | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ProjectMapIndex>;
    if (!parsed || parsed.version !== PROJECT_MAP_VERSION || !Array.isArray(parsed.files)) return null;
    const files: ProjectMapFileEntry[] = [];
    for (const item of parsed.files) {
      if (!item || typeof item.path !== 'string') continue;
      files.push({
        path: item.path,
        size: typeof item.size === 'number' ? item.size : 0,
        modified: typeof item.modified === 'string' ? item.modified : '',
        language: item.language ?? languageForPath(item.path),
        imports: Array.isArray(item.imports) ? item.imports.filter((v): v is string => typeof v === 'string') : [],
        localDependencies: Array.isArray(item.localDependencies)
          ? item.localDependencies.filter((v): v is string => typeof v === 'string')
          : [],
        externalDependencies: Array.isArray(item.externalDependencies)
          ? item.externalDependencies.filter((v): v is string => typeof v === 'string')
          : [],
      });
    }
    return {
      version: PROJECT_MAP_VERSION,
      generatedAt: typeof parsed.generatedAt === 'number' ? parsed.generatedAt : 0,
      files,
      manifests: Array.isArray(parsed.manifests) ? (parsed.manifests as ProjectMapManifest[]) : [],
      externalPackages: Array.isArray(parsed.externalPackages)
        ? parsed.externalPackages.filter((v): v is string => typeof v === 'string')
        : [],
      stats: parsed.stats ?? {
        fileCount: files.length,
        indexedBytes: 0,
        reusedFiles: 0,
        parsedFiles: files.length,
        skippedLargeFiles: 0,
        languages: {},
      },
    };
  } catch {
    return null;
  }
}

export interface ProjectMapIO {
  listTree: (rootPath: string) => Promise<ProjectTreeFile[]>;
  readFile: (absolutePath: string) => Promise<string>;
}

const DEFAULT_IO: ProjectMapIO = {
  listTree: (rootPath) => listProjectTree(rootPath, { maxFiles: PROJECT_MAP_MAX_FILES }),
  readFile: (absolutePath) => backendInvoke<string>('fs_read_file', { path: absolutePath }),
};

export interface BuildProjectMapOptions {
  previous?: ProjectMapIndex | null;
  io?: Partial<ProjectMapIO>;
  now?: () => number;
}

/**
 * Index project source files and manifests incrementally. A file whose size and
 * modified timestamp still match the previous index is reused without reading
 * or parsing it again.
 */
export async function buildProjectMap(
  rootPath: string,
  options: BuildProjectMapOptions = {},
): Promise<ProjectMapIndex> {
  const io: ProjectMapIO = { ...DEFAULT_IO, ...(options.io ?? {}) };
  const previousByPath = new Map((options.previous?.files ?? []).map((file) => [file.path, file]));
  const tree = await io.listTree(rootPath);
  const indexable = tree.filter((file) => isIndexablePath(file.path)).sort((a, b) => a.path.localeCompare(b.path));
  const filesSet = new Set(indexable.map((file) => file.path));

  let reusedFiles = 0;
  let parsedFiles = 0;
  let skippedLargeFiles = 0;
  let indexedBytes = 0;
  const parsedEntries: Array<{ file: ProjectTreeFile; imports: string[] }> = [];
  const manifests: ProjectMapManifest[] = [];

  for (const file of indexable) {
    if (file.size > PROJECT_MAP_MAX_FILE_BYTES) {
      skippedLargeFiles += 1;
      continue;
    }
    const previous = previousByPath.get(file.path);
    let imports: string[];
    let contentForManifest: string | null = null;
    const reusable =
      previous &&
      previous.size === file.size &&
      previous.modified === file.modified &&
      !manifestNameOf(file.path);
    if (reusable) {
      imports = previous.imports;
      reusedFiles += 1;
    } else {
      let content = '';
      try {
        content = await io.readFile(file.absolutePath);
      } catch {
        continue;
      }
      if (typeof content !== 'string') continue;
      imports = parseImportSpecifiers(file.path, content);
      parsedFiles += 1;
      if (manifestNameOf(file.path)) contentForManifest = content;
    }
    indexedBytes += file.size;
    parsedEntries.push({ file, imports });
    if (contentForManifest !== null) {
      const manifest = parseManifest(file.path, contentForManifest);
      if (manifest) manifests.push(manifest);
    }
  }

  const files: ProjectMapFileEntry[] = parsedEntries.map(({ file, imports }) => {
    const language = languageForPath(file.path);
    const localDependencies = new Set<string>();
    const externalDependencies = new Set<string>();
    for (const specifier of imports) {
      const local = resolveLocalImport(file.path, specifier, filesSet);
      if (local) localDependencies.add(local);
      else {
        const pkg = packageNameForSpecifier(specifier, language);
        if (pkg) externalDependencies.add(pkg);
      }
    }
    return {
      path: file.path,
      size: file.size,
      modified: file.modified,
      language,
      imports,
      localDependencies: Array.from(localDependencies).sort(),
      externalDependencies: Array.from(externalDependencies).sort(),
    };
  });

  // Manifests reused from a previous index keep their parsed dependency list.
  for (const previousManifest of options.previous?.manifests ?? []) {
    if (manifests.some((manifest) => manifest.path === previousManifest.path)) continue;
    const current = files.find((file) => file.path === previousManifest.path);
    if (current) manifests.push(previousManifest);
  }
  manifests.sort((a, b) => a.path.localeCompare(b.path));

  const externalPackages = new Set<string>();
  for (const manifest of manifests) {
    for (const dep of manifest.dependencies) externalPackages.add(dep);
  }
  for (const file of files) {
    for (const dep of file.externalDependencies) externalPackages.add(dep);
  }

  const languages: Record<string, number> = {};
  for (const file of files) languages[file.language] = (languages[file.language] ?? 0) + 1;

  return {
    version: PROJECT_MAP_VERSION,
    generatedAt: options.now?.() ?? Date.now(),
    files,
    manifests,
    externalPackages: Array.from(externalPackages).sort(),
    stats: {
      fileCount: files.length,
      indexedBytes,
      reusedFiles,
      parsedFiles,
      skippedLargeFiles,
      languages,
    },
  };
}

/** Reverse edges: which project files import the given file. Local only. */
export function dependentsOf(map: ProjectMapIndex, path: string): string[] {
  return map.files
    .filter((file) => file.localDependencies.includes(path))
    .map((file) => file.path)
    .sort();
}

export interface ProjectMapHub {
  path: string;
  dependents: number;
}

export function topDependencyHubs(map: ProjectMapIndex, limit = 5): ProjectMapHub[] {
  const counts = new Map<string, number>();
  for (const file of map.files) {
    for (const dep of file.localDependencies) {
      counts.set(dep, (counts.get(dep) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([path, dependents]) => ({ path, dependents }))
    .sort((a, b) => b.dependents - a.dependents || a.path.localeCompare(b.path))
    .slice(0, limit);
}

/**
 * Deterministic local explanation of the index, generated only when the user
 * requests it. No model is called: it only summarises the stored nodes/edges.
 */
export function explainProjectMap(map: ProjectMapIndex, focusPath?: string | null): string {
  const lines: string[] = [];
  lines.push(
    `Project map indexed ${map.stats.fileCount} files (${map.stats.parsedFiles} parsed this pass, ${map.stats.reusedFiles} unchanged and reused).`,
  );
  const langs = Object.entries(map.stats.languages)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([language, count]) => `${language} ${count}`);
  if (langs.length > 0) lines.push(`Languages: ${langs.join(', ')}.`);
  if (map.manifests.length > 0) {
    const manifestText = map.manifests
      .map((manifest) => `${manifest.path}${manifest.name ? ` (${manifest.name})` : ''}: ${manifest.dependencies.length} deps`)
      .join('; ');
    lines.push(`Manifests: ${manifestText}.`);
  }
  const hubs = topDependencyHubs(map, 5);
  if (hubs.length > 0) {
    lines.push(
      `Most imported local files: ${hubs.map((hub) => `${hub.path} (${hub.dependents})`).join(', ')}.`,
    );
  }
  if (focusPath) {
    const focus = map.files.find((file) => file.path === focusPath || file.path.endsWith(`/${focusPath}`));
    if (!focus) {
      lines.push(`No indexed file matched "${focusPath}".`);
    } else {
      const deps = focus.localDependencies.length ? focus.localDependencies.join(', ') : 'none';
      const importers = dependentsOf(map, focus.path);
      lines.push(`File ${focus.path} (${focus.language}) imports: ${deps}.`);
      lines.push(`Imported by: ${importers.length ? importers.join(', ') : 'none'}.`);
      const external = focus.externalDependencies.length ? focus.externalDependencies.join(', ') : 'none';
      lines.push(`External packages used directly: ${external}.`);
    }
  }
  return lines.join('\n');
}
