import { useEffect, useState } from 'react';
import { workspaceSettled } from '$lib/stores/defaultChat';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useNativeSystemIcon } from '$lib/react/useNativeSystemIcon';
import { get } from '$lib/stores/storeCompat';
import { getCurrentWindow } from '@tauri-apps/api/window';
import AppShell from '$lib/components/layout/AppShell.tsx';
import CommandPalette from '$lib/components/shared/CommandPalette.tsx';
import FloatingSearch from '$lib/components/shared/FloatingSearch.tsx';
import Toasts from '$lib/components/shared/Toasts.tsx';
import AgentPlacementModal from '$lib/components/shared/AgentPlacementModal.tsx';
import NewFolderModal from '$lib/components/shared/NewFolderModal.tsx';
import CloneRepoModal from '$lib/components/shared/CloneRepoModal.tsx';
import SettingsModal from '$lib/components/shared/SettingsModal.tsx';
import SnapshotDraw from '$lib/components/shared/SnapshotDraw.tsx';
import AwaySummary from '$lib/components/orchestrator/AwaySummary.tsx';
import AgentNotifications from '$lib/components/orchestrator/AgentNotifications.tsx';
import InboxPanel from '$lib/components/orchestrator/InboxPanel.tsx';
import { useStore } from '$lib/react/useStore';
import { useLayoutStore } from '$lib/stores/zustand/layout';
import {
  settingsOpen,
  closeSettings,
  agentSpawnOpen,
  closeAgentSpawn,
} from '$lib/stores/layout';
import {
  newFolderPromptOpen,
  cloneRepoPromptOpen,
  initializeWorkspaces,
  saveProjectState,
  activeProjectId,
} from '$lib/stores/workspace';
import { activeTheme, loadThemes } from '$lib/stores/theme';
import { getElectronBridge } from '$lib/platform/bridge';
import { initDefaultCommands } from '$lib/stores/commandpalette';
import { requestNotificationPermission } from '$lib/stores/notification';
import { startMachineHealthWatch } from '$lib/services/machine-health';
import { startPastedKeyCleanup } from '$lib/services/pasted-keys';
import { keepRunningInBackground } from '$lib/services/background-run';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { loadCustomProviders } from '$lib/stores/customProviders';
import { initJevAgentTool } from '$lib/stores/jevAgentTool';
import { maybeAutoReconnectRemote, hydrateRemoteTokens } from '$lib/stores/remoteWorkspace';
import {
  uiZoom,
  uiFontSize,
  fontSize,
  resolvedFontFamily,
  matchTerminalFont,
  userShortcuts,
  matchShortcut,
  type KeyboardShortcut,
  backgroundImageEnabled,
  interfaceTransparency,
  backgroundImageBlur,
  backgroundGlassOpacity,
  uiVibrancy,
  uiContrast,
  applyColorGrading,
  closeBehavior,
  browserThemeMode,
} from '$lib/stores/settings';
import {
  initBackground,
  applyBackgroundImage,
  applyInterfaceFrost,
  applyBackgroundAppearance,
  applyWallpaperGlass,
} from '$lib/stores/background';
import { initNavigationHistory } from '$lib/stores/navigation';
import { initApiKeyCache } from '$lib/services/ai-keychain';
import { initMcpBridge } from '$lib/stores/mcpBridge';
import { initPhoneLink } from '$lib/services/phone-link';
import { initSnapshots } from '$lib/services/snapshots';
import { initComputerUse } from '$lib/stores/computerUse';
import { initAgentPill } from '$lib/services/agent-pill';
import { initDashMainClient } from '$lib/services/dash-client';
import { initDashHost } from '$lib/services/dash-host-main';
import { initComputerUseAccess } from '$lib/services/computer-use-access';
import { initTurnFiles } from '$lib/services/turn-files';
import { initModelCapabilities } from '$lib/services/model-capabilities';
import DesktopGrantHost from '$lib/components/shared/DesktopGrantHost';
import LinkApprovalHost from '$lib/components/shared/LinkApprovalHost';
import ServerProjectHost from '$lib/components/shared/ServerProjectHost';
import { initMachineLinks } from '$lib/services/machine-links';
import { applyUiFontSize } from '$lib/services/ui-typography';
import { ensureWindowUsable, isTauriRuntime } from '$lib/utils/tauri';
import { isModalOpen } from '$lib/react/useModalFocus';
import { isColdLaunch } from '$lib/utils/coldLaunch';
import LaunchSplash from '$lib/components/layout/LaunchSplash.tsx';
import { startHistoryPreload } from '$lib/stores/agentHistory';
import { openLaunchTargets, type LaunchTarget } from '$lib/services/launch-targets';

const ZOOM_LEVELS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const;

/**
 * How long quitting will wait for agent worktrees to be reclaimed before
 * closing anyway. Generous enough for a few `git apply` round-trips, short
 * enough that quit never feels stuck; the next project load sweeps the rest.
 */
const EXIT_RECLAIM_BUDGET_MS = 4_000;

function zoomIn() {
  uiZoom.update((z) => {
    const next = ZOOM_LEVELS.find((level) => level > z);
    return next ?? z;
  });
}

function zoomOut() {
  uiZoom.update((z) => {
    const next = [...ZOOM_LEVELS].reverse().find((level) => level < z);
    return next ?? z;
  });
}

export default function App() {
  useNativeSystemIcon();
  const isSettingsOpen = useStore(settingsOpen);
  const settingsBrowserHandoff = useLayoutStore((state) => state.settingsBrowserHandoff);
  const appThemeValue = useStore(activeTheme);
  const browserThemeModeValue = useStore(browserThemeMode);
  const resolvedBrowserTheme: 'light' | 'dark' =
    browserThemeModeValue !== 'system'
      ? browserThemeModeValue
      : (appThemeValue?.type ??
        (typeof document !== 'undefined' && document.documentElement.classList.contains('light-theme')
          ? 'light'
          : 'dark'));

  useEffect(() => {
    void getElectronBridge()?.browser.setDefaultPageTheme?.(resolvedBrowserTheme).catch(() => {});
  }, [resolvedBrowserTheme]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const registration = listen('mcp:opening-browser', () => {
      useLayoutStore.getState().dismissSettingsForBrowser();
    }).catch(() => undefined);
    const browserLinks = listen<string>('app:open-web-link', ({ payload }) => {
      void openUrlInPreviewPanel(payload, { inApp: true });
    }).catch(() => undefined);
    return () => {
      void registration.then((unlisten) => unlisten?.());
      void browserLinks.then((unlisten) => unlisten?.());
    };
  }, []);
  useEffect(() => (isTauriRuntime() ? startMachineHealthWatch() : undefined), []);
  useEffect(() => (isTauriRuntime() ? startPastedKeyCleanup() : undefined), []);
  const isAgentSpawnOpen = useStore(agentSpawnOpen);
  // The old Spawn Agents dialog is gone: the "spawn agent" shortcut opens the
  // "+" agent launcher instead (AgentQuickAdd clears this flag when it does).
  // With no launcher on screen nothing would ever clear it, and a launcher
  // mounting later would pop open unasked — so drop an unanswered request.
  useEffect(() => {
    if (!isAgentSpawnOpen) return;
    const timer = window.setTimeout(() => {
      if (get(agentSpawnOpen)) closeAgentSpawn();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [isAgentSpawnOpen]);
  const isNewFolderPromptOpen = useStore(newFolderPromptOpen);
  const isCloneRepoPromptOpen = useStore(cloneRepoPromptOpen);
  const [workspaceReady, setWorkspaceReady] = useState(false);

  useEffect(() => {
    if (isTauriRuntime()) {
      initApiKeyCache();
      loadThemes();
      initBackground();
    }

    const workspacesReady = import('$lib/services/postUpdateCleanup')
      .then((m) => m.closeAgentPanelsAfterUpdate())
      .catch(() => {})
      .then(() => initializeWorkspaces());
    let mounted = true;
    if (isColdLaunch) {
      const revealWorkspace = () => {
        if (mounted) setWorkspaceReady(true);
      };
      void workspacesReady.then(revealWorkspace, revealWorkspace);
    }
    const openLaunchPaths = async (targets: LaunchTarget[]) => {
      try {
        await openLaunchTargets(targets);
      } catch (error) {
        console.error('Failed to open what was passed to Spacron:', error);
      }
    };
    void workspacesReady.then(async () => {
      if (!isTauriRuntime()) return;
      try {
        await openLaunchPaths(await invoke<LaunchTarget[]>('app_launch_paths'));
      } catch (error) {
        console.error('Failed to read the paths passed to Spacron:', error);
      }
    }).catch(() => {}).finally(() => {
      // The last project (or a folder passed in) is open: the stage may now open its default chat.
      workspaceSettled.set(true);
    });
    // A second launch (Explorer's "Open with Spacron" while this window is
    // already open) exits at once and forwards its paths here instead.
    let unlistenOpenPaths: (() => void) | undefined;
    if (isTauriRuntime()) {
      void listen<LaunchTarget[]>('app:open-paths', (event) => {
        void workspacesReady.then(() => openLaunchPaths(event.payload));
      }).then((unlisten) => {
        unlistenOpenPaths = unlisten;
      });
    }
    initDefaultCommands();
    if (isTauriRuntime()) {
      requestNotificationPermission();
      // User-added OpenAI-compatible providers join every picker once loaded.
      void loadCustomProviders();
      startHistoryPreload();
      // A restarted Windows dev window can occasionally be restored at a
      // tiny native size (visible to the OS, but effectively hidden). Recover
      // only that invalid geometry and leave normal user sizing untouched.
      void ensureWindowUsable();
      initMcpBridge();
      initPhoneLink();
      // After the bridge: pushes the computer-use switch to the MCP server and
      // listens for the permission requests `DesktopGrantHost` answers.
      initComputerUse();
      initDashHost();
      if (getElectronBridge()?.dash) initDashMainClient();
      else initAgentPill();
      initComputerUseAccess();
      initTurnFiles();
      initMachineLinks();
      initSnapshots();
      initJevAgentTool();
      // Redraw model capability icons when Rust's background refresh (startup,
      // or a newly saved API key) learns new model lists.
      initModelCapabilities();
      // Tokens live in the OS keychain; load them into session memory so the
      // remote manager can prefill edit forms and reconnect without waiting.
      void hydrateRemoteTokens();
      // Opt-in: if a remote is flagged to reconnect on startup, dial it so a
      // workspace whose agents are still running on the box comes back on its own.
      // Fails fast + rolls back to Local if the box is offline, so this can't hang boot.
      void maybeAutoReconnectRemote();
    }
    initNavigationHistory();

    const unsubFrost = interfaceTransparency.subscribe((value) => {
      applyInterfaceFrost(value);
    });

    const unsubBgEnabled = backgroundImageEnabled.subscribe(() => applyBackgroundImage());

    let bgAppearanceRuns = 0;
    const applyAppearanceLive = () => {
      if (bgAppearanceRuns < 2) {
        bgAppearanceRuns += 1;
        return;
      }
      applyBackgroundAppearance(get(backgroundImageBlur));
    };
    const unsubBgBlur = backgroundImageBlur.subscribe(applyAppearanceLive);
    const unsubGlass = backgroundGlassOpacity.subscribe(applyWallpaperGlass);

    const applyGrading = () => applyColorGrading(get(uiVibrancy), get(uiContrast));
    const unsubVibrancy = uiVibrancy.subscribe(applyGrading);
    const unsubContrast = uiContrast.subscribe(applyGrading);

    let unlistenClose: (() => void) | undefined;
    if (isTauriRuntime()) {
      const win = getCurrentWindow();
      win
        .onCloseRequested(async (event) => {
          const projectId = get(activeProjectId);
          if (projectId) saveProjectState(projectId);

          if (!event.quit && get(closeBehavior) === 'background') {
            event.preventDefault();
            if (await keepRunningInBackground()) return;
            if (!projectId) {
              await win.destroy();
              return;
            }
          }

          if (!event.quit && get(closeBehavior) === 'minimize') {
            event.preventDefault();
            await win.minimize();
            return;
          }

          // Reclaim agent worktrees so quitting doesn't leave checkouts behind
          // in `.spacron/worktrees/`. Each one is staged onto its branch first,
          // and anything git says still holds work is kept — see
          // `reclaimProjectWorktrees`.
          //
          // Bounded, because quit must not hang on a slow or locked git repo.
          // Whatever this run doesn't finish is swept on the next project load,
          // so being cut off is safe rather than lossy.
          if (projectId) {
            event.preventDefault();
            try {
              const { reclaimProjectWorktrees } = await import('$lib/stores/orchestrator');
              await Promise.race([
                reclaimProjectWorktrees(projectId),
                new Promise((resolve) => setTimeout(resolve, EXIT_RECLAIM_BUDGET_MS)),
              ]);
            } catch (e) {
              console.error('Worktree reclaim on exit failed:', e);
            }
            await win.destroy();
          }
        })
        .then((unlisten) => {
          unlistenClose = unlisten;
        });
    }

    const handleScroll = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });

    const unsubscribeZoom = uiZoom.subscribe((zoom) => {
      document.documentElement.style.setProperty('--ui-zoom-percent', `${zoom}`);
    });

    const unsubscribeUiFontSize = uiFontSize.subscribe((size) => {
      applyUiFontSize(size);
    });

    // Publish the editor typeface globally. Plenty of surfaces outside the
    // editor render code (diffs, problems, the source-control panel) and already
    // ask for `var(--editor-font-family)` — but CodeEditor only sets it inline on
    // its own container, so every one of them silently fell back to plain
    // `monospace` at whatever hardcoded size it picked. Setting both vars on the
    // root is what makes those existing references resolve. Code text remains
    // controlled by the editor font-size setting, independently of UI text.
    const unsubscribeFontSize = fontSize.subscribe((size) => {
      document.documentElement.style.setProperty('--editor-font-size', `${size}px`);
    });
    const unsubscribeFontFamily = resolvedFontFamily.subscribe((family) => {
      document.documentElement.style.setProperty('--editor-font-family', family);
      // Terminal panes set this for themselves. Chats outside a pane (bots) need
      // it too, or "Match terminal" drops them to a thinner system font.
      document.documentElement.style.setProperty('--terminal-font-family', family);
    });

    // "Match terminal font and color": publish the terminal's family and text
    // colour as the app-wide UI font/text colour by overriding the root vars.
    // Inline root styles beat the stylesheet's :root values; clearing them
    // restores the theme. Terminal foreground mirrors terminal-theme.ts.
    const applyMatchTerminal = () => {
      const rootEl = document.documentElement;
      if (get(matchTerminalFont)) {
        const light = rootEl.classList.contains('light-theme');
        rootEl.style.setProperty('--font-sans', get(resolvedFontFamily));
        rootEl.style.setProperty('--text-primary', light ? '#171717' : '#ffffff');
        rootEl.style.setProperty('--text-color', light ? '#171717' : '#ffffff');
      } else {
        rootEl.style.removeProperty('--font-sans');
        rootEl.style.removeProperty('--text-primary');
        rootEl.style.removeProperty('--text-color');
      }
    };
    const unsubscribeMatchTerminal = matchTerminalFont.subscribe(applyMatchTerminal);
    const unsubscribeMatchFamily = resolvedFontFamily.subscribe(applyMatchTerminal);
    const matchObserver = new MutationObserver(applyMatchTerminal);
    matchObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    let activeShortcuts: KeyboardShortcut[] = [];
    const unsubscribeShortcuts = userShortcuts.subscribe((value) => {
      activeShortcuts = value || [];
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isModalOpen()) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.getAttribute?.('data-shortcut-recorder') === 'true') return;

      const matchAction = (id: string) =>
        activeShortcuts.some((shortcut) => {
          if (!shortcut) return false;
          const target = shortcut.id.startsWith('custom_') ? shortcut.action : shortcut.id;
          return target === id && matchShortcut(event, shortcut.keys);
        });

      if (matchAction('zoomIn')) {
        event.preventDefault();
        zoomIn();
      } else if (matchAction('zoomOut')) {
        event.preventDefault();
        zoomOut();
      } else if (matchAction('resetZoom')) {
        event.preventDefault();
        uiZoom.set(100);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      mounted = false;
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('keydown', handleKeyDown);
      unsubscribeZoom();
      unsubscribeUiFontSize();
      unsubscribeFontSize();
      unsubscribeFontFamily();
      unsubscribeMatchTerminal();
      unsubscribeMatchFamily();
      matchObserver.disconnect();
      unlistenClose?.();
      unlistenOpenPaths?.();
      unsubscribeShortcuts();
      unsubFrost();
      unsubBgEnabled();
      unsubBgBlur();
      unsubGlass();
      unsubVibrancy();
      unsubContrast();
    };
  }, []);

  return (
    <>
      <AppShell />

      <CommandPalette />
      <FloatingSearch />
      <AgentNotifications />
      <AwaySummary />
      <InboxPanel />
      <Toasts />
      <DesktopGrantHost />
      <LinkApprovalHost />
      <ServerProjectHost />
      <SnapshotDraw />

      {(isSettingsOpen || settingsBrowserHandoff) && <SettingsModal active={isSettingsOpen} onclose={closeSettings} />}


      {/* Layers over the spawn modal — every spawn path (manual or orchestrator)
          routes its "worktree or main repo?" question through this one host. */}
      <AgentPlacementModal />

      {isNewFolderPromptOpen && <NewFolderModal />}
      {isCloneRepoPromptOpen && <CloneRepoModal />}

      {isColdLaunch && <LaunchSplash workspaceReady={workspaceReady} />}
    </>
  );
}
