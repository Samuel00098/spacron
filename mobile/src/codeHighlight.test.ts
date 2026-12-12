import { describe, expect, it } from 'vitest';
import { syntaxColors, tokenizeCode } from './codeHighlight';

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

  it('provides distinct palettes for dark and light modes', () => {
    expect(syntaxColors(true).keyword).not.toBe(syntaxColors(false).keyword);
    expect(syntaxColors(true).plain).not.toBe(syntaxColors(false).plain);
  });
});
