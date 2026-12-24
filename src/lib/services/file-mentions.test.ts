import { describe, expect, it, vi } from 'vitest';
import {
  extractFileMentionCandidates,
  formatFileMention,
  pickBestFileMatch,
  resolveFileMentions,
  resolveProjectFileMentions,
} from './file-mentions';

const PROJECT_FILES = [
  'README.md',
  'package.json',
  'tsconfig.json',
  'src/lib/components/shared/SettingsModal.tsx',
  'src/lib/services/voice-input.ts',
  'src/lib/services/file-mentions.ts',
  'docs/architecture-notes.pdf',
  'docs/My Report.docx',
  'docs/budget.xlsx',
  'src/app/page.tsx',
  'src/marketing/page.tsx',
];

describe('formatFileMention', () => {
  it('uses bare @path when there are no spaces and quotes paths with spaces', () => {
    expect(formatFileMention('src/lib/services/voice-input.ts')).toBe('@src/lib/services/voice-input.ts');
    expect(formatFileMention('docs/My Report.docx')).toBe('@"docs/My Report.docx"');
    expect(formatFileMention('docs\\spec.pdf')).toBe('@docs/spec.pdf');
  });
});

describe('extractFileMentionCandidates', () => {
  it('extracts bracketed, @, spoken at-ext, and explicit file-cue mentions', () => {
    expect(extractFileMentionCandidates('Check @[README.md] and @voice-input.ts').map((m) => m.query)).toEqual([
      'README.md',
      'voice-input.ts',
    ]);
    expect(extractFileMentionCandidates('Look at settings modal.tsx please').map((m) => m.query)).toEqual([
      'settings modal.tsx',
    ]);
    expect(extractFileMentionCandidates('Look at the file voice input and update it').map((m) => m.query)).toEqual([
      'voice input',
    ]);
  });

  it('leaves emails, times, and ordinary English untouched', () => {
    expect(extractFileMentionCandidates('email me@example.com at 5.30')).toEqual([]);
    expect(extractFileMentionCandidates('meet at home and look at the modal')).toEqual([]);
    expect(extractFileMentionCandidates('check docs at foo.bar')).toEqual([]);
  });
});

describe('pickBestFileMatch', () => {
  it('matches exact paths, basenames, and normalized multi-word spoken filenames', () => {
    expect(pickBestFileMatch('README.md', PROJECT_FILES)).toBe('README.md');
    expect(pickBestFileMatch('settings modal.tsx', PROJECT_FILES)).toBe('src/lib/components/shared/SettingsModal.tsx');
    expect(pickBestFileMatch('voice input.ts', PROJECT_FILES)).toBe('src/lib/services/voice-input.ts');
    expect(pickBestFileMatch('my report.docx', PROJECT_FILES)).toBe('docs/My Report.docx');
    expect(pickBestFileMatch('architecture notes.pdf', PROJECT_FILES)).toBe('docs/architecture-notes.pdf');
    expect(pickBestFileMatch('budget.xlsx', PROJECT_FILES)).toBe('docs/budget.xlsx');
    expect(pickBestFileMatch('voice input', PROJECT_FILES)).toBe('src/lib/services/voice-input.ts');
  });

  it('respects explicit extensions and refuses ambiguous ties', () => {
    expect(pickBestFileMatch('readme.docx', PROJECT_FILES)).toBeNull();
    expect(pickBestFileMatch('page.tsx', ['src/a/page.tsx', 'src/b/page.tsx'])).toBe('src/a/page.tsx');
    expect(pickBestFileMatch('my page.tsx', ['src/a/my-page.tsx', 'src/b/my_page.tsx'])).toBeNull();
  });
});

describe('resolveFileMentions', () => {
  it('frames matched project files in Spacron @mention syntax', () => {
    expect(resolveFileMentions('Check at settings modal.tsx and @[my report.docx]', PROJECT_FILES))
      .toBe('Check @src/lib/components/shared/SettingsModal.tsx and @"docs/My Report.docx"');
    expect(resolveFileMentions('Review at the file budget and at architecture notes.pdf', PROJECT_FILES))
      .toBe('Review @docs/budget.xlsx and @docs/architecture-notes.pdf');
    expect(resolveFileMentions('Check @file-mentions.ts', PROJECT_FILES))
      .toBe('Check @src/lib/services/file-mentions.ts');
  });

  it('still frames explicit @ or spoken file.ext mentions when no project match exists', () => {
    expect(resolveFileMentions('Check @[plan.docx]', [])).toBe('Check @plan.docx');
    expect(resolveFileMentions('Look at notes.md', [])).toBe('Look @notes.md');
    expect(resolveFileMentions('Look at the file unknown', [])).toBe('Look at the file unknown');
  });
});

describe('resolveProjectFileMentions', () => {
  it('skips querying when no file mention is present', async () => {
    const lister = vi.fn(async () => PROJECT_FILES);
    expect(await resolveProjectFileMentions('Just a normal sentence', '/repo', lister)).toBe('Just a normal sentence');
    expect(lister).not.toHaveBeenCalled();
  });

  it('queries chat_list_files only for detected candidates and resolves matches', async () => {
    const lister = vi.fn(async (_root: string, query: string) =>
      PROJECT_FILES.filter((f) => f.toLowerCase().replace(/[\s_-]/g, '').includes(query.toLowerCase())),
    );
    const out = await resolveProjectFileMentions('Update at settings modal.tsx and @[README.md]', '/repo', lister);
    expect(out).toBe('Update @src/lib/components/shared/SettingsModal.tsx and @README.md');
    expect(lister).toHaveBeenCalled();
  });
});
