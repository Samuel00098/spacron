import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { prepareDevSessionData } from './devSession';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spacron-dev-session-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it('gives development its own storage and carries settings and the encryption key over once', () => {
  fs.mkdirSync(path.join(root, 'Local Storage', 'leveldb'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Local Storage', 'leveldb', '1.log'), 'settings');
  fs.writeFileSync(path.join(root, 'Local Storage', 'leveldb', 'LOCK'), '');
  fs.mkdirSync(path.join(root, 'Partitions'));
  fs.writeFileSync(path.join(root, 'Local State'), 'key');

  const target = prepareDevSessionData(root);
  expect(target).not.toBe(root);
  expect(fs.readFileSync(path.join(target, 'Local State'), 'utf8')).toBe('key');
  const log = path.join(target, 'Local Storage', 'leveldb', '1.log');
  expect(fs.readFileSync(log, 'utf8')).toBe('settings');
  expect(fs.existsSync(path.join(target, 'Local Storage', 'leveldb', 'LOCK'))).toBe(false);
  expect(fs.existsSync(path.join(target, 'Partitions'))).toBe(false);

  fs.writeFileSync(log, 'development');
  prepareDevSessionData(root);
  expect(fs.readFileSync(log, 'utf8')).toBe('development');
});

it('works when there is nothing to carry over', () => {
  expect(fs.existsSync(prepareDevSessionData(root))).toBe(true);
});
