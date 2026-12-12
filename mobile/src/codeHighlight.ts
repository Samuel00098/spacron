/**
 * Lightweight, zero-dependency syntax tokenizer for mobile code blocks and code files.
 * Pure TypeScript so it runs identically in React Native and Vitest.
 */

export type SyntaxKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'number'
  | 'type'
  | 'function'
  | 'property'
  | 'operator';

export type SyntaxToken = { kind: SyntaxKind; text: string };

const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'def', 'defer', 'del', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends',
  'false', 'finally', 'fn', 'for', 'from', 'fun', 'func', 'function', 'global', 'go', 'if',
  'impl', 'import', 'in', 'interface', 'is', 'lambda', 'let', 'loop', 'match', 'mod', 'mut',
  'new', 'nil', 'none', 'nonlocal', 'not', 'null', 'or', 'package', 'pass', 'private', 'protected',
  'pub', 'public', 'raise', 'range', 'readonly', 'ref', 'return', 'select', 'self', 'static',
  'struct', 'super', 'switch', 'this', 'throw', 'trait', 'true', 'try', 'type', 'typeof', 'undefined',
  'unsafe', 'use', 'val', 'var', 'void', 'where', 'while', 'with', 'yield', 'True', 'False', 'None',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'JOIN',
  'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'AS', 'AND', 'OR', 'NOT',
  'CREATE', 'TABLE', 'ALTER', 'DROP', 'INDEX', 'PRIMARY', 'KEY', 'NULL', 'TRUE', 'FALSE',
]);

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac',
  'function', 'export', 'local', 'return', 'exit', 'echo', 'cd', 'npm', 'npx', 'git', 'cargo',
  'python', 'node', 'curl', 'rm', 'cp', 'mv', 'mkdir', 'ls', 'cat', 'grep', 'sed', 'awk', 'true', 'false',
]);

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'ps1', 'powershell', 'dockerfile', 'makefile', 'env', 'ini']);
const SQL_LANGS = new Set(['sql', 'sqlite', 'postgres', 'postgresql', 'mysql']);
const JSON_LANGS = new Set(['json', 'jsonc']);
const MARKUP_LANGS = new Set(['html', 'htm', 'xml', 'svg', 'jsx', 'tsx']);
const CSS_LANGS = new Set(['css', 'scss', 'less']);
const YAML_TOML_LANGS = new Set(['yaml', 'yml', 'toml', 'ini', 'env']);
const MD_LANGS = new Set(['md', 'markdown', 'mdx']);

const LANG_LABELS: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  rs: 'Rust',
  go: 'Go',
  json: 'JSON',
  jsonc: 'JSONC',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  md: 'Markdown',
  markdown: 'Markdown',
  mdx: 'MDX',
  sh: 'Shell',
  bash: 'Bash',
  zsh: 'Zsh',
  ps1: 'PowerShell',
  yml: 'YAML',
  yaml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  svg: 'SVG',
  sql: 'SQL',
  c: 'C',
  h: 'C Header',
  cpp: 'C++',
  hpp: 'C++ Header',
  java: 'Java',
  kt: 'Kotlin',
  swift: 'Swift',
  rb: 'Ruby',
  php: 'PHP',
  dockerfile: 'Dockerfile',
  gradle: 'Gradle',
};

function normalizeLang(lang: string): string {
  return lang.trim().toLowerCase().replace(/^language-/, '');
}

export function languageLabel(extOrName: string): string {
  const key = normalizeLang(extOrName);
  return LANG_LABELS[key] ?? (key ? key.toUpperCase() : 'Text');
}

/** Accent color for file icons in Project Files list so code files stand out by language. */
export function fileAccentColor(name: string, folder: boolean, isDark: boolean): string | null {
  if (folder) return null;
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? '' : name.toLowerCase();
  if (ext === 'ts' || ext === 'tsx') return isDark ? '#60A5FA' : '#2563EB';
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return isDark ? '#FACC15' : '#CA8A04';
  if (ext === 'py') return isDark ? '#4ADE80' : '#16A34A';
  if (ext === 'rs' || ext === 'swift' || ext === 'html' || ext === 'htm') return isDark ? '#FB923C' : '#EA580C';
  if (ext === 'css' || ext === 'scss' || ext === 'less' || ext === 'kt') return isDark ? '#C084FC' : '#9333EA';
  if (ext === 'json' || ext === 'jsonc' || ext === 'toml' || ext === 'yaml' || ext === 'yml') return isDark ? '#2DD4BF' : '#0D9488';
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return isDark ? '#93C5FD' : '#1D4ED8';
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'ps1') return isDark ? '#34D399' : '#059669';
  if (ext === 'go' || ext === 'sql') return isDark ? '#38BDF8' : '#0284C7';
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'gif' || ext === 'webp' || ext === 'svg') return isDark ? '#F472B6' : '#DB2777';
  return null;
}

/** Tokenize a code snippet into styled runs. */
export function tokenizeCode(source: string, rawLang = '', maxChars = 120000): SyntaxToken[] {
  if (!source) return [];
  if (source.length > maxChars) return [{ kind: 'plain', text: source }];

  const lang = normalizeLang(rawLang);
  const hashComment = HASH_COMMENT_LANGS.has(lang);
  const isSql = SQL_LANGS.has(lang);
  const isJson = JSON_LANGS.has(lang);
  const isMarkup = MARKUP_LANGS.has(lang);
  const isCss = CSS_LANGS.has(lang);
  const isYamlToml = YAML_TOML_LANGS.has(lang);
  const isMd = MD_LANGS.has(lang);
  const isShell = lang === 'sh' || lang === 'bash' || lang === 'zsh' || lang === 'shell' || lang === 'ps1';

  const out: SyntaxToken[] = [];
  let plain = '';
  const flush = () => {
    if (plain) {
      out.push({ kind: 'plain', text: plain });
      plain = '';
    }
  };
  const push = (kind: SyntaxKind, text: string) => {
    if (!text) return;
    if (kind === 'plain') {
      plain += text;
      return;
    }
    flush();
    const prev = out[out.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else out.push({ kind, text });
  };

  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    const lineStart = i === 0 || source[i - 1] === '\n';

    // Markdown source mode: headings, fences, blockquotes
    if (isMd && lineStart) {
      if (ch === '#') {
        const nl = source.indexOf('\n', i);
        const stop = nl === -1 ? n : nl;
        push('keyword', source.slice(i, stop));
        i = stop;
        continue;
      }
      if (source.startsWith('```', i) || source.startsWith('~~~', i)) {
        const nl = source.indexOf('\n', i);
        const stop = nl === -1 ? n : nl;
        push('type', source.slice(i, stop));
        i = stop;
        continue;
      }
      if (ch === '>') {
        const nl = source.indexOf('\n', i);
        const stop = nl === -1 ? n : nl;
        push('comment', source.slice(i, stop));
        i = stop;
        continue;
      }
    }

    // YAML / TOML / INI sections and keys at line start
    if (isYamlToml && lineStart) {
      const sec = /^\[[^\]]+\]/.exec(source.slice(i));
      if (sec) {
        push('type', sec[0]);
        i += sec[0].length;
        continue;
      }
      const key = /^[ \t]*([A-Za-z0-9_.-]+)(?=[ \t]*[:=])/.exec(source.slice(i));
      if (key) {
        const lead = key[0].slice(0, key[0].length - key[1].length);
        if (lead) push('plain', lead);
        push('property', key[1]);
        i += key[0].length;
        continue;
      }
    }

    // Block comments /* ... */ or <!-- ... -->
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      push('comment', source.slice(i, stop));
      i = stop;
      continue;
    }
    if (isMarkup && source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      const stop = end === -1 ? n : end + 3;
      push('comment', source.slice(i, stop));
      i = stop;
      continue;
    }

    // Line comments //, #, --
    if ((ch === '/' && next === '/' && !isJson && !isMd) || (isSql && ch === '-' && next === '-') || (hashComment && ch === '#')) {
      const nl = source.indexOf('\n', i);
      const stop = nl === -1 ? n : nl;
      push('comment', source.slice(i, stop));
      i = stop;
      continue;
    }

    // CSS hex colors (#fff, #3b82f6) and @rules
    if (isCss && ch === '#') {
      const hex = /^#[0-9a-fA-F]{3,8}\b/.exec(source.slice(i));
      if (hex) {
        push('number', hex[0]);
        i += hex[0].length;
        continue;
      }
    }
    if ((isCss || lang === 'py' || lang === 'python' || lang === 'ts' || lang === 'tsx' || lang === 'java' || lang === 'kt' || lang === 'swift') && ch === '@') {
      const dec = /^@[A-Za-z_-][A-Za-z0-9_-]*/.exec(source.slice(i));
      if (dec) {
        push('function', dec[0]);
        i += dec[0].length;
        continue;
      }
    }

    // Strings: ", ', `
    if (ch === '"' || ch === '\'' || (ch === '`' && !isSql)) {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === quote) { j += 1; break; }
        if (quote !== '`' && source[j] === '\n') break;
        j += 1;
      }
      const token = source.slice(i, j);
      if (isJson && quote === '"') {
        const after = source.slice(j).match(/^[ \t]*:/);
        push(after ? 'property' : 'string', token);
      } else {
        push('string', token);
      }
      i = j;
      continue;
    }

    // HTML/JSX tags like <div or </View
    if (isMarkup && ch === '<' && /[A-Za-z/]/.test(next)) {
      const m = /^<\/?[A-Za-z][A-Za-z0-9._:-]*/.exec(source.slice(i));
      if (m) {
        push('keyword', m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Numbers (hex, binary, float, int, CSS units)
    if (/[0-9]/.test(ch) && !/[A-Za-z_$]/.test(source[i - 1] ?? '')) {
      const m = isCss
        ? /^(?:\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?)/.exec(source.slice(i))
        : /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
      if (m) {
        push('number', m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions, CSS properties
    if (/[A-Za-z_$]/.test(ch) || (isCss && ch === '-' && next === '-')) {
      const m = /^[A-Za-z_$-][A-Za-z0-9_$-]*/.exec(source.slice(i));
      if (m) {
        const word = m[0];
        const after = source.slice(i + word.length);
        const afterChar = after[0] ?? '';
        const prevChar = source[i - 1] ?? '';
        if (isCss && /^[ \t]*:/.test(after)) {
          push('property', word);
        } else if (isCss && prevChar === '.') {
          push('type', word);
        } else if (isShell ? SHELL_KEYWORDS.has(word) : KEYWORDS.has(word) || (isSql && KEYWORDS.has(word.toUpperCase()))) {
          push('keyword', word);
        } else if (afterChar === '(') {
          push('function', word);
        } else if (prevChar === '.') {
          push('property', word);
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          push('type', word);
        } else {
          push('plain', word);
        }
        i += word.length;
        continue;
      }
    }

    // Operators
    if ('=+-*/%!&|<>?:'.includes(ch)) {
      push('operator', ch);
      i += 1;
      continue;
    }

    plain += ch;
    i += 1;
  }

  flush();
  return out;
}

/** Split tokenized code into per-line token arrays while preserving multi-line comments/strings. */
export function tokenizeCodeLines(source: string, rawLang = '', maxChars = 120000): SyntaxToken[][] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const tokens = tokenizeCode(normalized, rawLang, maxChars);
  const lines: SyntaxToken[][] = [[]];
  for (const tok of tokens) {
    if (!tok.text.includes('\n')) {
      lines[lines.length - 1].push(tok);
      continue;
    }
    const parts = tok.text.split('\n');
    for (let idx = 0; idx < parts.length; idx += 1) {
      if (idx > 0) lines.push([]);
      if (parts[idx]) lines[lines.length - 1].push({ kind: tok.kind, text: parts[idx] });
    }
  }
  return lines;
}

export function syntaxColors(isDark: boolean): Record<SyntaxKind, string> {
  if (isDark) {
    return {
      plain: '#F5F5F7',
      comment: '#7B7B88',
      string: '#A5D6FF',
      keyword: '#FF7B72',
      number: '#D2A8FF',
      type: '#7EE787',
      function: '#D2A8FF',
      property: '#79C0FF',
      operator: '#79C0FF',
    };
  }
  return {
    plain: '#18181D',
    comment: '#6E7781',
    string: '#0A3069',
    keyword: '#CF222E',
    number: '#8250DF',
    type: '#116329',
    function: '#8250DF',
    property: '#0550AE',
    operator: '#0550AE',
  };
}
