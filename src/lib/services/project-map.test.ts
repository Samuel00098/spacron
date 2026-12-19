import { describe, expect, it, vi } from 'vitest';
import {
  buildProjectMap,
  dependentsOf,
  explainProjectMap,
  isIndexablePath,
  parseImportSpecifiers,
  parseProjectMap,
  resolveLocalImport,
  topDependencyHubs,
  type ProjectMapIndex,
} from './project-map';
import type { ProjectTreeFile } from './time-machine';

function treeFile(path: string, size = 10, modified = '2026-01-01'): ProjectTreeFile {
  return { path, absolutePath: `/repo/${path}`, size, modified };
}

describe('project map parsing', () => {
  it('extracts JS/TS imports without duplicates', () => {
    const source = [
      "import { a } from './b';",
      'import type { C } from "../c";',
      "export { d } from '$lib/d';",
      "const e = require('pkg/e');",
      "const f = await import('./lazy');",
      "// import { nope } from './ignored';",
    ].join('\n');
    expect(parseImportSpecifiers('src/a.ts', source)).toEqual([
      '$lib/d',
      '../c',
      './b',
      './lazy',
      'pkg/e',
    ]);
  });

  it('extracts Python, Rust, Go and CSS imports', () => {
    expect(parseImportSpecifiers('app/main.py', 'from .models import User\nimport os, sys as system')).toEqual([
      '.models',
      'os',
      'sys',
    ]);
    expect(parseImportSpecifiers('src/lib.rs', 'use serde::Serialize;\npub use crate::thing::Thing;')).toEqual([
      'crate::thing::Thing',
      'serde::Serialize',
    ]);
    expect(parseImportSpecifiers('main.go', 'import (\n  "fmt"\n  m "example.com/mod"\n)')).toEqual([
      'example.com/mod',
      'fmt',
    ]);
    expect(parseImportSpecifiers('src/app.css', '@import "./base.css";\n@import url("./theme.css");')).toEqual([
      './base.css',
      './theme.css',
    ]);
  });

  it('resolves relative imports against indexed files', () => {
    const files = new Set(['src/b.ts', 'src/components/index.ts', 'src/styles.css']);
    expect(resolveLocalImport('src/a.ts', './b', files)).toBe('src/b.ts');
    expect(resolveLocalImport('src/a.ts', './components', files)).toBe('src/components/index.ts');
    expect(resolveLocalImport('src/a.ts', './styles.css', files)).toBe('src/styles.css');
    expect(resolveLocalImport('src/a.ts', 'react', files)).toBeNull();
  });

  it('skips lockfiles and minified bundles', () => {
    expect(isIndexablePath('package-lock.json')).toBe(false);
    expect(isIndexablePath('dist/app.min.js')).toBe(false);
    expect(isIndexablePath('src/app.ts')).toBe(true);
  });
});

describe('buildProjectMap', () => {
  const tree = [
    treeFile('package.json', 100),
    treeFile('src/a.ts', 60),
    treeFile('src/b.ts', 40),
    treeFile('src/logo.png', 400),
    treeFile('Cargo.toml', 30),
  ];
  const contents: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'demo',
      dependencies: { react: '^19.0.0' },
      devDependencies: { vitest: '^3.0.0' },
    }),
    'src/a.ts': "import { b } from './b';\nimport React from 'react';\nimport fs from 'node:fs';",
    'src/b.ts': "export const b = 1;\nimport './a';",
    'Cargo.toml': '[package]\nname = "demo"\n[dependencies]\nserde = "1"',
  };

  it('indexes files, resolves edges and reads manifests', async () => {
    const readFile = vi.fn(async (path: string) => contents[path.replace('/repo/', '')] ?? '');
    const map = await buildProjectMap('/repo', {
      io: { listTree: async () => tree, readFile },
      now: () => 1234,
    });
    expect(map.generatedAt).toBe(1234);
    expect(map.files.map((file) => file.path)).toEqual([
      'Cargo.toml',
      'package.json',
      'src/a.ts',
      'src/b.ts',
    ]);
    const a = map.files.find((file) => file.path === 'src/a.ts')!;
    expect(a.localDependencies).toEqual(['src/b.ts']);
    expect(a.externalDependencies).toEqual(['react']);
    expect(map.manifests.map((manifest) => manifest.kind).sort()).toEqual(['cargo', 'npm']);
    expect(map.externalPackages).toEqual(expect.arrayContaining(['react', 'serde', 'vitest']));
    expect(map.stats.parsedFiles).toBe(4);
    expect(readFile).not.toHaveBeenCalledWith('/repo/src/logo.png');
  });

  it('reuses unchanged files from the previous index', async () => {
    const firstRead = vi.fn(async (path: string) => contents[path.replace('/repo/', '')] ?? '');
    const first = await buildProjectMap('/repo', {
      io: { listTree: async () => tree, readFile: firstRead },
      now: () => 1,
    });
    const secondRead = vi.fn(async (path: string) => contents[path.replace('/repo/', '')] ?? '');
    const second = await buildProjectMap('/repo', {
      previous: first,
      io: { listTree: async () => tree, readFile: secondRead },
      now: () => 2,
    });
    expect(second.stats.reusedFiles).toBe(2);
    expect(second.stats.parsedFiles).toBe(2);
    // Manifests are always re-read so their dependency list cannot go stale.
    expect(secondRead).toHaveBeenCalledWith('/repo/package.json');
    expect(secondRead).not.toHaveBeenCalledWith('/repo/src/a.ts');
    expect(second.files.find((file) => file.path === 'src/a.ts')?.localDependencies).toEqual(['src/b.ts']);
  });

  it('parses PEP 621 and Poetry dependencies', async () => {
    const pyTree = [treeFile('pyproject.toml', 80)];
    const raw = [
      '[project]',
      'name = "demo"',
      'dependencies = [',
      '  "fastapi>=0.100",',
      '  "httpx",',
      ']',
      '[tool.poetry.dependencies]',
      'pydantic = "^2"',
    ].join('\n');
    const map = await buildProjectMap('/repo', {
      io: { listTree: async () => pyTree, readFile: async () => raw },
      now: () => 1,
    });
    expect(map.manifests[0].dependencies).toEqual(['fastapi', 'httpx', 'pydantic']);
  });

  it('round-trips through JSON and explains only the stored graph', () => {
    const map: ProjectMapIndex = {
      version: 1,
      generatedAt: 5,
      files: [
        {
          path: 'src/a.ts',
          size: 10,
          modified: 'm',
          language: 'ts',
          imports: ['./b'],
          localDependencies: ['src/b.ts'],
          externalDependencies: ['react'],
        },
        {
          path: 'src/b.ts',
          size: 10,
          modified: 'm',
          language: 'ts',
          imports: [],
          localDependencies: [],
          externalDependencies: [],
        },
      ],
      manifests: [],
      externalPackages: ['react'],
      stats: {
        fileCount: 2,
        indexedBytes: 20,
        reusedFiles: 0,
        parsedFiles: 2,
        skippedLargeFiles: 0,
        languages: { ts: 2 },
      },
    };
    const parsed = parseProjectMap(JSON.stringify(map))!;
    expect(parsed.files).toHaveLength(2);
    expect(dependentsOf(parsed, 'src/b.ts')).toEqual(['src/a.ts']);
    expect(topDependencyHubs(parsed)).toEqual([{ path: 'src/b.ts', dependents: 1 }]);
    const explanation = explainProjectMap(parsed, 'src/a.ts');
    expect(explanation).toContain('Project map indexed 2 files');
    expect(explanation).toContain('src/a.ts (ts) imports: src/b.ts');
    expect(explanation).toContain('External packages used directly: react');
    expect(parseProjectMap('{not json')).toBeNull();
  });
});
