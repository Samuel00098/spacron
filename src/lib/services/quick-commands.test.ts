import { beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async (_name: string, _args: Record<string, unknown>): Promise<unknown> => null));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const { parseQuickCommand, runQuickCommand } = await import('./quick-commands');

beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });

it.each([
  ['Open Chrome.', { kind: 'open', target: 'chrome' }],
  ['Hey Dash, can you please open the Spotify app for me?', { kind: 'open', target: 'spotify', url: 'https://open.spotify.com/' }],
  ['open my downloads folder', { kind: 'folder', target: 'downloads' }],
  ['go to github.com/openai', { kind: 'url', url: 'https://github.com/openai', label: 'github.com' }],
  ['go to YouTube', { kind: 'url', url: 'https://www.youtube.com/', label: 'YouTube' }],
  ['search YouTube for salt and pepper', { kind: 'url', url: 'https://www.youtube.com/results?search_query=salt%20and%20pepper', label: 'YouTube for “salt and pepper”' }],
  ['Search for Lofi Beats on YouTube', { kind: 'url', url: 'https://www.youtube.com/results?search_query=Lofi%20Beats', label: 'YouTube for “Lofi Beats”' }],
  ['google weather in Lagos', { kind: 'url', url: 'https://www.google.com/search?q=weather%20in%20Lagos', label: 'Google for “weather in Lagos”' }],
  ['switch to Chrome', { kind: 'switch', target: 'chrome' }],
  ['minimise this window', { kind: 'minimize', target: '' }],
  ['Maximize Chrome', { kind: 'maximize', target: 'chrome' }],
  ['snap this to the left side', { kind: 'left', target: '' }],
  ['Turn the volume up, please.', { kind: 'volume_up' }],
  ['set the volume to 40 percent', { kind: 'volume_set', amount: 40 }],
  ['mute', { kind: 'mute' }],
  ['pause the music', { kind: 'pause' }],
  ['next song', { kind: 'next' }],
  ['lock my computer', { kind: 'lock' }],
])('does "%s" itself', (text, command) => {
  expect(parseQuickCommand(text)).toEqual(command);
});

it.each([
  'open Chrome and search for YouTube',
  'search YouTube for lofi and play the first one',
  'open Word then write a letter',
  'search for lofi',
  'search YouTube for it',
  'open the file I downloaded yesterday from my sister',
  'open it',
  'close Chrome',
  'mute my microphone in Zoom',
  'set the volume to 400',
  'play the newest video from my channel',
  'go to the settings page',
  'what time is it',
  'open Chrome\nopen Word',
  '',
])('leaves "%s" to the agent', (text) => {
  expect(parseQuickCommand(text)).toBeNull();
});

it('does not take a file for a website', () => {
  expect(parseQuickCommand('open report.pdf')).toEqual({ kind: 'open', target: 'report.pdf' });
});

it('uses the installed app before the website, and the agent when there is neither', async () => {
  const youtube = parseQuickCommand('open YouTube')!;
  invoke.mockResolvedValueOnce('YouTube');
  expect(await runQuickCommand(youtube)).toBe('Opened YouTube');
  expect(invoke).toHaveBeenCalledTimes(1);

  invoke.mockImplementation(async (_name, args) => (args.action === 'open_url' ? '' : null));
  expect(await runQuickCommand(youtube)).toBe('Opened YouTube');
  expect(invoke).toHaveBeenLastCalledWith('desktop_quick_action', { action: 'open_url', target: 'https://www.youtube.com/', amount: null });

  expect(await runQuickCommand(parseQuickCommand('open report.pdf')!)).toBeNull();
});
