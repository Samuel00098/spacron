import { describe, expect, it } from 'vitest';
import {
  captureStageToolReturnTarget,
  isFullscreenRoom,
  resolveStageExpansion,
  type StageToolSurfaceSnapshot,
} from './fullscreenRooms.ts';

describe('isFullscreenRoom', () => {
  it('claims Tasks, Sketch, and Library', () => {
    expect(isFullscreenRoom('tasks')).toBe(true);
    expect(isFullscreenRoom('sketch')).toBe(true);
    expect(isFullscreenRoom('library')).toBe(true);
  });

  it('leaves every other room tileable', () => {
    for (const room of ['terminal', 'editor', 'preview', 'review', 'agent:7', 'workspace']) {
      expect(isFullscreenRoom(room)).toBe(false);
    }
  });
});

describe('resolveStageExpansion', () => {
  it('fills the stage with a fullscreen-only room whenever it is active', () => {
    expect(resolveStageExpansion('sketch', null)).toEqual({ room: 'sketch', forced: true });
    expect(resolveStageExpansion('tasks', null)).toEqual({ room: 'tasks', forced: true });
    expect(resolveStageExpansion('library', null)).toEqual({ room: 'library', forced: true });
  });

  it('leaves an ordinary active room to the grid', () => {
    expect(resolveStageExpansion('terminal', null)).toEqual({ room: null, forced: false });
  });

  it('reports a user zoom as unforced, so it stays dismissable', () => {
    expect(resolveStageExpansion('terminal', 'terminal')).toEqual({
      room: 'terminal',
      forced: false,
    });
  });

  // The whole point of deriving rather than storing: a fullscreen room outranks
  // whatever `expandedRoom` happens to hold, so no path that clears the zoom can
  // drop Tasks or Sketch into a tile.
  it('outranks a stale zoom on another room', () => {
    expect(resolveStageExpansion('sketch', 'terminal')).toEqual({ room: 'sketch', forced: true });
  });

  // Leaving Sketch for the terminal must not hand the terminal a full-stage zoom
  // the user never asked for — the stage goes back to that room's normal tiling.
  it('releases the stage when focus moves off a fullscreen room', () => {
    expect(resolveStageExpansion('editor', null)).toEqual({ room: null, forced: false });
  });

  it('expands nothing on an empty stage', () => {
    expect(resolveStageExpansion(null, null)).toEqual({ room: null, forced: false });
  });
});

describe('captureStageToolReturnTarget', () => {
  const empty: StageToolSurfaceSnapshot = {
    botsOpen: false,
    selectedBotId: null,
    standaloneChatOpen: false,
    selectedStandaloneChatId: null,
    projectListChat: null,
    activeRoom: null,
  };

  it('captures a project list chat before opening a stage tool', () => {
    expect(
      captureStageToolReturnTarget(null, {
        ...empty,
        projectListChat: { projectId: 'proj-1', recordId: 'chat-1' },
        activeRoom: 'terminal',
      }),
    ).toEqual({ kind: 'project-list-chat', projectId: 'proj-1', recordId: 'chat-1' });
  });

  it('captures standalone chat and bots in overlay precedence order', () => {
    expect(
      captureStageToolReturnTarget(null, {
        ...empty,
        botsOpen: true,
        selectedBotId: 'bot-1',
        standaloneChatOpen: true,
        selectedStandaloneChatId: 'sc-1',
      }),
    ).toEqual({ kind: 'bots', botId: 'bot-1' });

    expect(
      captureStageToolReturnTarget(null, {
        ...empty,
        standaloneChatOpen: true,
        selectedStandaloneChatId: 'sc-1',
        projectListChat: { projectId: 'proj-1', recordId: 'chat-1' },
      }),
    ).toEqual({ kind: 'standalone-chat', recordId: 'sc-1' });
  });

  it('preserves the original return target when switching between Tasks, Library, and Sketch', () => {
    const saved = { kind: 'project-list-chat' as const, projectId: 'proj-1', recordId: 'chat-1' };
    expect(
      captureStageToolReturnTarget(saved, {
        ...empty,
        activeRoom: 'tasks',
      }),
    ).toEqual(saved);
    expect(
      captureStageToolReturnTarget(saved, {
        ...empty,
        activeRoom: 'library',
      }),
    ).toEqual(saved);
  });

  it('captures a normal active stage room when no overlay is open', () => {
    expect(
      captureStageToolReturnTarget(null, {
        ...empty,
        activeRoom: 'agent-4',
      }),
    ).toEqual({ kind: 'room', roomId: 'agent-4' });
  });
});
