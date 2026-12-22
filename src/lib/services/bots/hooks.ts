import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { bots, botSettings, LOCAL_HOST, runBotNow } from './bots';

type Session = { url: string; token: string; status: string; timer?: ReturnType<typeof setInterval> };
export const hooks = writable<Record<string, Session>>({});

export async function stopHook(id: string) {
  const session = get(hooks)[id];
  if (!session) return;
  clearInterval(session.timer);
  await invoke('bot_hook_stop', { id });
  hooks.update(all => {
    const next = { ...all };
    delete next[id];
    return next;
  });
}

export async function startHook(id: string, event: string) {
  const bot = get(bots).find(b => b.id === id);
  if (!bot?.enabled || !get(botSettings).enabled || bot.boxId !== LOCAL_HOST) throw Error('Enable this local bot and schedules first.');
  const credentials = await invoke<{ url: string; token: string } | null>('bot_hook_start', { id, event, watchFile: event === '' });
  if (!credentials) return;
  const session: Session = { ...credentials, status: 'Listening' };
  let busy = false;
  const current = () => get(botSettings).enabled && get(bots).some(item => item === bot);
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      if (!current()) {
        await stopHook(id);
        return;
      }
      if (!await invoke<boolean>('bot_hook_take', { id }) || get(hooks)[id] !== session) return;
      if (!current()) return;
      await runBotNow(id);
      session.status = 'Triggered at ' + new Date().toLocaleTimeString();
    } catch (e) {
      session.status = String(e);
    } finally {
      busy = false;
    }
    if (get(hooks)[id] === session) hooks.update(all => ({ ...all }));
  }
  session.timer = setInterval(() => void poll(), 3000);
  hooks.update(all => ({ ...all, [id]: session }));
}
