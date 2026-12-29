import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { get } from '$lib/stores/storeCompat';
import { terminalCursorStyle, terminalFontSize, resolvedFontFamily } from '$lib/stores/settings';
import { activeTheme } from '$lib/stores/theme';
import { buildTerminalThemePalette, resolveTerminalBackground, resolveTerminalMinimumContrastRatio } from '$lib/components/terminal/terminal-theme';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { invoke } from '@tauri-apps/api/core';
import { openAgentLogin, type PtySession } from './pty-bridge';
import { refreshUsage, type DetectedAgent } from '$lib/stores/usage';
import { refreshAccounts } from '$lib/stores/agentAccounts';
import { showToast } from '$lib/stores/notification';
import './provider-login.css';

let active: HTMLDialogElement | undefined;

export async function startProviderLogin({ command, name, accountId }: {
  command: string; name: string; accountId?: string;
}) {
  if (active) {
    active.focus();
    showToast('Finish or cancel the current sign-in first.', 'info');
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'provider-login';
  const heading = document.createElement('strong');
  heading.id = 'provider-login-title';
  heading.textContent = `Sign in to ${name}`;
  dialog.setAttribute('aria-labelledby', heading.id);
  const message = document.createElement('p');
  const output = document.createElement('div');
  const toggle = document.createElement('button');
  const close = document.createElement('button');
  close.textContent = 'Cancel';
  dialog.append(heading, message, output, toggle, close);
  document.body.append(dialog);
  dialog.show();
  active = dialog;

  let session: PtySession | undefined;
  let ended = false;
  let timer: ReturnType<typeof setTimeout>;
  let poll: ReturnType<typeof setInterval>;
  const themeType = get(activeTheme)?.type;
  const light = themeType ? themeType === 'light' : document.documentElement.classList.contains('light-theme');
  const surface = getComputedStyle(document.documentElement).getPropertyValue('--terminal-surface-rgb');
  const background = resolveTerminalBackground(light, 'dom', surface);
  output.style.background = resolveTerminalBackground(light, 'webgl', surface);
  const term = new Terminal({
    cols: 88, rows: 20, scrollback: 150, cursorBlink: true, cursorStyle: get(terminalCursorStyle),
    fontSize: get(terminalFontSize), fontFamily: get(resolvedFontFamily), lineHeight: 1.12,
    allowTransparency: true, theme: buildTerminalThemePalette(light, background),
    minimumContrastRatio: resolveTerminalMinimumContrastRatio(light),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_, url) => {
    if (url.startsWith('https://')) void invoke('preview_open_in_browser', { url }).catch(() =>
      showToast('Could not open the sign-in link.', 'error'));
  }));
  const host = document.createElement('div');
  output.append(host);
  term.open(host);
  function fitPrompt() {
    if (output.hidden || !host.clientWidth || !host.clientHeight) return;
    fit.fit();
    if (!ended) void session?.resize(term.cols, term.rows).catch(() => {});
  }
  const observer = new ResizeObserver(fitPrompt);
  observer.observe(host);
  term.onData(data => { if (!ended) void session?.write(data).catch(() => {}); });

  function expand(visible: boolean) {
    dialog.classList.toggle('expanded', visible);
    output.hidden = !visible;
    toggle.textContent = visible ? 'Hide prompts' : 'Show prompts';
    toggle.setAttribute('aria-expanded', String(visible));
    if (visible) {
      fitPrompt();
      term.focus();
    }
  }
  toggle.onclick = () => expand(output.hidden);
  const interactive = ['opencode', 'gemini', 'droid', 'kimi', 'amp', 'cody'].includes(command);
  message.textContent = interactive
    ? 'Follow the provider prompts below. Use the arrow keys and Enter to choose an option.'
    : 'Finish in your browser. If it does not open, check the provider prompts.';
  expand(interactive);

  function stop() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    clearInterval(poll);
    void session?.close().catch(() => {});
    void refreshAccounts();
    void refreshUsage(true);
  }
  function dismiss() {
    if (active !== dialog) return;
    stop();
    active = undefined;
    observer.disconnect();
    term.dispose();
    dialog.close();
    dialog.remove();
  }
  function failed(reason: string) {
    stop();
    message.textContent = reason;
    close.textContent = 'Close';
    expand(true);
  }
  close.onclick = dismiss;
  dialog.onkeydown = event => { if (event.key === 'Escape') event.stopPropagation(); };
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  timer = setTimeout(() => failed('Sign-in timed out. Close and try again.'), 600000);

  try {
    session = await openAgentLogin(command, accountId, {
      onData: bytes => { if (!ended) term.write(bytes); },
      onExit: code => {
        if (ended) return;
        if (code !== 0) {
          failed(`${name} could not finish sign-in. Check the provider message below.`);
          return;
        }
        dismiss();
        showToast(`${name} login closed. Refreshing account status.`, 'info');
      },
    });
    if (ended) {
      await session.close();
      return;
    }
    fitPrompt();
    // First-run agents stay open for chat. Stop them as soon as the
    // credential appears, without sending any input on the user's behalf.
    if (command === 'gemini' || command === 'droid') {
      let checking = false;
      poll = setInterval(async () => {
        if (checking || ended) return;
        checking = true;
        try {
          const agents = await invoke<DetectedAgent[]>('usage_detect_agents', { force: true });
          if (!ended && agents.some(a => a.command === command && a.signedIn)) {
            dismiss();
            showToast(`Signed in to ${name}`, 'success');
          }
        } catch { /* A transient scan failure should not abort authentication. */ }
        finally { checking = false; }
      }, 4000);
    }
  } catch (error) {
    dismiss();
    throw error;
  }
}
