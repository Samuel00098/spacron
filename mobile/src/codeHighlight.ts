/**
 * Lightweight, zero-dependency syntax tokenizer for mobile code blocks.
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
  'unsafe', 'use', 'val', 'var', 'void', 'where', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'JOIN',
  'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'AS', 'AND', 'OR', 'NOT',
  'CREATE', 'TABLE', 'ALTER', 'DROP', 'INDEX', 'PRIMARY', 'KEY', 'NULL', 'TRUE', 'FALSE',
]);

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac',
  'function', 'export', 'local', 'return', 'exit', 'echo', 'cd', 'npm', 'npx', 'git', 'cargo',
  'python', 'node', 'curl', 'rm', 'cp', 'mv', 'mkdir', 'ls', 'cat', 'grep', 'sed', 'awk', 'true', 'false',
]);

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'ps1', 'powershell', 'dockerfile', 'makefile']);
const SQL_LANGS = new Set(['sql', 'sqlite', 'postgres', 'postgresql', 'mysql']);
const JSON_LANGS = new Set(['json', 'jsonc']);
const MARKUP_LANGS = new Set(['html', 'htm', 'xml', 'svg', 'jsx', 'tsx']);

function normalizeLang(lang: string): string {
  return lang.trim().toLowerCase().replace(/^language-/, '');
}

/** Tokenize a code snippet into styled runs; caps work on huge blocks so scrolling stays silky. */
export function tokenizeCode(source: string, rawLang = ''): SyntaxToken[] {
  if (!source) return [];
  if (source.length > 14000) return [{ kind: 'plain', text: source }];

  const lang = normalizeLang(rawLang);
  const hashComment = HASH_COMMENT_LANGS.has(lang);
  const isSql = SQL_LANGS.has(lang);
  const isJson = JSON_LANGS.has(lang);
  const isMarkup = MARKUP_LANGS.has(lang);
  const isShell = lang === 'sh' || lang === 'bash' || lang === 'zsh' || lang === 'shell';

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
    if ((ch === '/' && next === '/' && !isJson) || (isSql && ch === '-' && next === '-') || (hashComment && ch === '#')) {
      const nl = source.indexOf('\n', i);
      const stop = nl === -1 ? n : nl;
      push('comment', source.slice(i, stop));
      i = stop;
      continue;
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
    if (isMarkup && ch === '<' && (/[A-Za-z/]/.test(next))) {
      const m = /^<\/?[A-Za-z][A-Za-z0-9._:-]*/.exec(source.slice(i));
      if (m) {
        push('keyword', m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Numbers (hex, binary, float, int)
    if (/[0-9]/.test(ch) && !/[A-Za-z_$]/.test(source[i - 1] ?? '')) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
      if (m) {
        push('number', m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(source.slice(i));
      if (m) {
        const word = m[0];
        const afterChar = source[i + word.length] ?? '';
        const prevChar = source[i - 1] ?? '';
        if (isShell ? SHELL_KEYWORDS.has(word) : KEYWORDS.has(word) || (isSql && KEYWORDS.has(word.toUpperCase()))) {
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
