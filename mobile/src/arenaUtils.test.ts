import { describe, expect, it } from 'vitest';
import {
  arenaRunSummary,
  competitorLabel,
  formatArenaDuration,
  formatArenaMoney,
  hasDuplicateSlots,
  sampleArenaRuns,
} from './arenaUtils';

describe('arenaUtils', () => {
  it('formats durations and costs cleanly', () => {
    expect(formatArenaDuration(0)).toBe('0:00');
    expect(formatArenaDuration(65_000)).toBe('1:05');
    expect(formatArenaDuration(-5)).toBe('0:00');
    expect(formatArenaMoney(0.03)).toBe('$0.03');
    expect(formatArenaMoney(0.0025)).toBe('$0.0025');
    expect(formatArenaMoney(1.5, 'EUR')).toBe('EUR 1.50');
  });

  it('detects duplicate competitor slots while allowing same agent with different model or reasoning', () => {
    expect(hasDuplicateSlots([
      { id: 1, command: 'codex', name: 'Codex', model: 'gpt-5', effort: 'low' },
      { id: 2, command: 'codex', name: 'Codex', model: 'gpt-5', effort: 'high' },
    ])).toBe(false);
    expect(hasDuplicateSlots([
      { id: 1, command: 'codex', name: 'Codex', model: 'gpt-5', effort: 'high' },
      { id: 2, command: 'codex', name: 'Codex', model: 'gpt-5', effort: 'high' },
    ])).toBe(true);
    expect(hasDuplicateSlots([
      { id: 1, command: 'codex', name: 'Codex' },
      { id: 2, command: '', name: '' },
    ])).toBe(false);
  });

  it('keeps competitor labels anonymous until revealed and summarizes run status', () => {
    const [run] = sampleArenaRuns();
    expect(competitorLabel(run.competitors[0], false)).toBe('Competitor 1');
    expect(competitorLabel(run.competitors[0], true)).toBe('Codex');
    expect(arenaRunSummary(run)).toEqual({ status: 'Finished', tone: 'idle', runningCount: 0 });

    const runningRun = {
      ...run,
      competitors: [
        { ...run.competitors[0], running: true, phase: 'Running' },
        run.competitors[1],
      ],
    };
    expect(arenaRunSummary(runningRun)).toEqual({ status: '1 running', tone: 'ok', runningCount: 1 });

    const blockedRun = {
      ...run,
      competitors: [
        { ...run.competitors[0], running: true, phase: 'Needs input' },
        run.competitors[1],
      ],
    };
    expect(arenaRunSummary(blockedRun).status).toBe('Needs input');
  });
});
