import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Session, WebContents } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SitePermissions } from './sitePermissions';

const SITE = 'https://meet.example.com/room';
let folder: string;
let tab: string | null;
let systemAccess: boolean;
const emit = vi.fn();
const session = { storagePath: 'C:\\data\\Partitions\\spacron-browser' } as Session;

const create = () => new SitePermissions({
  file: path.join(folder, 'permissions.json'), location: false, tabOf: () => tab, emit,
  systemAccess: async () => systemAccess,
});
const page = (url = SITE, own = session) => ({ getURL: () => url, session: own, reload: vi.fn() }) as unknown as WebContents;
const ask = (permissions: SitePermissions, wc: WebContents, permission: string, details = {}) => {
  const reply = vi.fn();
  permissions.request(wc.session, wc, permission, reply, { requestingUrl: wc.getURL(), ...details });
  return reply;
};
const asked = () => emit.mock.calls.filter(([name]) => name === 'browser:permission-requested').map(([, request]) => request);

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-permissions-'));
  tab = 'tab';
  systemAccess = true;
  emit.mockClear();
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it('asks once, then remembers the answer after a restart', async () => {
  const permissions = create();
  const wc = page();
  const first = ask(permissions, wc, 'media', { mediaTypes: ['video', 'audio'] });
  const again = ask(permissions, wc, 'media', { mediaTypes: ['audio', 'video'] });
  expect(asked()).toMatchObject([{ tabId: 'tab', origin: 'https://meet.example.com', kinds: ['microphone', 'camera'] }]);
  expect(permissions.check(session, wc, 'media', SITE, { mediaType: 'audio' })).toBe(false);
  permissions.answer(asked()[0].id, 'allow');
  await vi.waitFor(() => expect(again).toHaveBeenCalledWith(true));
  expect(first).toHaveBeenCalledWith(true);

  const restarted = create();
  const later = ask(restarted, wc, 'media', { mediaTypes: ['audio'] });
  await vi.waitFor(() => expect(later).toHaveBeenCalledWith(true));
  expect(asked()).toHaveLength(1);
  expect(restarted.check(session, wc, 'media', SITE, { mediaType: 'video' })).toBe(true);
  expect(restarted.check(session, null, 'notifications', SITE, {})).toBe(false);
});

it('keeps answers apart per profile', () => {
  const permissions = create();
  ask(permissions, page(), 'notifications');
  permissions.answer(asked()[0].id, 'allow');
  const other = { storagePath: '/data/Partitions/spacron-profile-1' } as Session;
  expect(permissions.check(session, null, 'notifications', SITE, {})).toBe(true);
  expect(permissions.check(other, null, 'notifications', SITE, {})).toBe(false);
});

it('never saves answers of a session that is not saved', () => {
  const permissions = create();
  const temporary = { storagePath: null } as Session;
  ask(permissions, page(SITE, temporary), 'notifications');
  permissions.answer(asked()[0].id, 'allow');
  expect(permissions.check(temporary, null, 'notifications', SITE, {})).toBe(true);
  expect(fs.existsSync(path.join(folder, 'permissions.json'))).toBe(false);
});

it('refuses without asking when nobody can answer or the page may not have it', () => {
  const permissions = create();
  expect(ask(permissions, page('http://example.com/'), 'notifications')).toHaveBeenCalledWith(false);
  expect(ask(permissions, page(), 'geolocation')).toHaveBeenCalledWith(false);
  expect(ask(permissions, page(), 'midi')).toHaveBeenCalledWith(false);
  expect(ask(permissions, page(), 'notifications', { requestingUrl: 'https://ads.example/' })).toHaveBeenCalledWith(false);
  tab = null;
  expect(ask(permissions, page(), 'notifications')).toHaveBeenCalledWith(false);
  expect(ask(permissions, page(), 'fullscreen')).toHaveBeenCalledWith(true);
  expect(asked()).toEqual([]);
});

it('does not use an allowed site from a page nobody is in front of', () => {
  const permissions = create();
  const wc = page();
  ask(permissions, wc, 'notifications');
  permissions.answer(asked()[0].id, 'allow');
  tab = null;
  expect(permissions.check(session, wc, 'notifications', SITE, {})).toBe(false);
  expect(ask(permissions, wc, 'notifications')).toHaveBeenCalledWith(false);
});

it('stays quiet after a dismissal until the page changes', async () => {
  const permissions = create();
  const wc = page();
  const reply = ask(permissions, wc, 'notifications');
  permissions.answer(asked()[0].id, 'dismiss');
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(false));
  ask(permissions, wc, 'notifications');
  expect(asked()).toHaveLength(1);
  permissions.leave(wc);
  const last = ask(permissions, wc, 'notifications');
  expect(asked()).toHaveLength(2);
  permissions.leave(wc);
  await vi.waitFor(() => expect(last).toHaveBeenCalledWith(false));
});

it('settles the same question in another tab', async () => {
  const permissions = create();
  const one = ask(permissions, page(), 'notifications');
  const two = ask(permissions, page(), 'notifications');
  permissions.answer(asked()[0].id, 'block');
  await vi.waitFor(() => expect(two).toHaveBeenCalledWith(false));
  expect(one).toHaveBeenCalledWith(false);
  expect(ask(permissions, page(), 'notifications')).toHaveBeenCalledWith(false);
  expect(asked()).toHaveLength(2);
});

it('respects the system switch and keeps a recording page loaded', async () => {
  const permissions = create();
  const wc = page();
  systemAccess = false;
  const refused = ask(permissions, wc, 'media', { mediaTypes: ['audio'] });
  permissions.answer(asked()[0].id, 'allow');
  await vi.waitFor(() => expect(refused).toHaveBeenCalledWith(false));
  expect(permissions.mustStayLoaded(wc)).toBe(false);
  systemAccess = true;
  const allowed = ask(permissions, wc, 'media', { mediaTypes: ['audio'] });
  await vi.waitFor(() => expect(allowed).toHaveBeenCalledWith(true));
  expect(permissions.mustStayLoaded(wc)).toBe(true);

  // Taking the microphone back has to end the recording.
  const microphone = permissions.menu(wc).find((item) => item.label === 'Microphone: Allowed')!;
  const block = (microphone.submenu as Array<{ label: string; click: () => void }>).find((item) => item.label === 'Block')!;
  block.click();
  expect(wc.reload).toHaveBeenCalled();
  expect(permissions.menu(wc).map((item) => item.label)).toContain('Microphone: Blocked');
});
