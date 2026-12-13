import { expect, it } from 'vitest';
import { correctDictation, restoreCodeNames } from './dictation-context';

it('keeps only explicit day and time corrections in prose', () => {
  expect(correctDictation('Monday, actually Tuesday at 5pm, no wait, 6pm.')).toBe('Tuesday at 6pm.');
  expect(correctDictation('Monday and Tuesday')).toBe('Monday and Tuesday');
  expect(correctDictation('"Monday, actually Tuesday"')).toBe('"Monday, actually Tuesday"');
});

it('restores unambiguous identifiers after code cues only', () => {
  expect(restoreCodeNames('Check the file cache and variable file cache', ['fileCache']))
    .toBe('Check the file cache and variable fileCache');
  expect(restoreCodeNames('function load file', ['loadFile', 'load_file'])).toBe('function load file');
});
