import { describe, expect, it } from 'vitest';
import { restoreAttachedFile, visibleUserMessage } from './messageFormat';

describe('visibleUserMessage', () => {
  it('unwraps the project brief envelope and keeps only the user task', () => {
    const raw = [
      'Before taking any action, read and follow ".spacron/project-brief/SKILL.md". Resolve a relative path from your working directory. It is standing configuration, not part of the task, so load it silently.',
      'YOUR TASK (follow the project brief before acting):',
      '<<<SPACRON_TASK',
      'please can you help me finish what claude code started',
      'SPACRON_TASK>>>',
    ].join('\n');
    expect(visibleUserMessage(raw)).toBe('please can you help me finish what claude code started');
  });

  it('strips side-chat context before unwrapping the project brief', () => {
    const raw = [
      '<spacron-side-chat-context>',
      'Earlier conversation summary',
      '</spacron-side-chat-context>',
      '',
      'Before taking any action, read and follow ".spacron/project-brief/SKILL.md". Resolve a relative path from your working directory.',
      'YOUR TASK (follow the project brief before acting):',
      '<<<SPACRON_TASK',
      'fix the notifications',
      'SPACRON_TASK>>>',
    ].join('\n');
    expect(visibleUserMessage(raw)).toBe('fix the notifications');
  });

  it('leaves normal user messages unchanged', () => {
    expect(visibleUserMessage('Check why builds are failing')).toBe('Check why builds are failing');
  });

  it('strips follow-up instructions before unwrapping the project brief', () => {
    const raw = [
      'Before taking any action, read and follow ".spacron/project-brief/SKILL.md". Resolve a relative path from your working directory.',
      'YOUR TASK (follow the project brief before acting):',
      '<<<SPACRON_TASK',
      'check the running chat',
      'SPACRON_TASK>>>',
      '',
      '<spacron-follow-up-instruction>At the end of every completed response, provide one follow-up.</spacron-follow-up-instruction>',
    ].join('\n');
    expect(visibleUserMessage(raw)).toBe('check the running chat');
  });
});

it('shows the phone filename without the desktop scratch path', () => {
  expect(visibleUserMessage('Review\n\nAttached file: C:\\Temp\\spacron\\pasted\\123-0-phone-report.pdf'))
    .toBe('Review\n\nAttached file: report.pdf');
});

it('puts the attached file path back after an edit, unless its line was deleted', () => {
  const original = 'Review\n\nAttached file: C:\\Temp\\spacron\\pasted\\123-0-phone-report.pdf';
  expect(restoreAttachedFile(original, 'Check\n\nAttached file: report.pdf')).toBe(original.replace('Review', 'Check'));
  expect(restoreAttachedFile(original, 'Check')).toBe('Check');
  expect(restoreAttachedFile('Hi', 'Hello')).toBe('Hello');
});
