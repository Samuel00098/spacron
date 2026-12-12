import { describe, expect, it } from 'vitest';
import { fileAccentColor, languageLabel, syntaxColors, tokenizeCode, tokenizeCodeLines } from './codeHighlight';

describe('tokenizeCode', () => {
  it('highlights keywords, functions, strings, numbers, types, and comments in TypeScript', () => {
    const tokens = tokenizeCode('const count: MyType = calc("ok", 42); // note', 'ts');
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'const')).toBe(true);
    expect(tokens.some((t) => t.kind === 'type' && t.text === 'MyType')).toBe(true);
    expect(tokens.some((t) => t.kind === 'function' && t.text === 'calc')).toBe(true);
    expect(tokens.some((t) => t.kind === 'string' && t.text === '"ok"')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '42')).toBe(true);
    expect(tokens.some((t) => t.kind === 'comment' && t.text === '// note')).toBe(true);
  });

  it('distinguishes JSON property keys from string values', () => {
    const tokens = tokenizeCode('{"name": "spacron", "count": 3}', 'json');
    expect(tokens.some((t) => t.kind === 'property' && t.text === '"name"')).toBe(true);
    expect(tokens.some((t) => t.kind === 'string' && t.text === '"spacron"')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '3')).toBe(true);
  });

  it('supports hash comments in python and bash', () => {
    const tokens = tokenizeCode('def run():\n  # comment\n  return True', 'python');
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'def')).toBe(true);
    expect(tokens.some((t) => t.kind === 'comment' && t.text === '# comment')).toBe(true);
  });

  it('highlights CSS properties, hex colors, and units', () => {
    const tokens = tokenizeCode('.card { color: #3b82f6; padding: 12px; }', 'css');
    expect(tokens.some((t) => t.kind === 'property' && t.text === 'color')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '#3b82f6')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '12px')).toBe(true);
  });

  it('preserves multi-line block comments when splitting into lines', () => {
    const lines = tokenizeCodeLines('/* line 1\nline 2 */\nconst a = 1;', 'ts');
    expect(lines).toHaveLength(3);
    expect(lines[0][0]).toEqual({ kind: 'comment', text: '/* line 1' });
    expect(lines[1][0]).toEqual({ kind: 'comment', text: 'line 2 */' });
    expect(lines[2].some((t) => t.kind === 'keyword' && t.text === 'const')).toBe(true);
  });

  it('maps language labels and distinct file accent colors', () => {
    expect(languageLabel('tsx')).toBe('TSX');
    expect(languageLabel('py')).toBe('Python');
    expect(fileAccentColor('App.tsx', false, true)).toBeTruthy();
    expect(fileAccentColor('folder', true, true)).toBeNull();
  });

  it('provides distinct palettes for dark and light modes', () => {
    expect(syntaxColors(true).keyword).not.toBe(syntaxColors(false).keyword);
    expect(syntaxColors(true).plain).not.toBe(syntaxColors(false).plain);
  });
});
