import { app, shell, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const APP_ID = 'com.samue.spacron';
// Explorer can retain the original Electron branding for an existing taskbar group.
const DEV_APP_ID = `${APP_ID}.dev`;
const DEV_TOAST_ACTIVATOR = '{B8574027-1C68-4DB3-B5F5-D6682A5B1109}';

function updateTaskbarShortcuts(iconPath: string, appRoot: string): void {
  const pinnedDirectory = path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer',
    'Quick Launch', 'User Pinned', 'TaskBar');
  const executable = path.normalize(process.execPath).toLowerCase();
  const shortcuts = fs.existsSync(pinnedDirectory)
    ? fs.readdirSync(pinnedDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.lnk')
      .map((entry) => path.join(pinnedDirectory, entry.name))
    : [];
  if (!app.isPackaged) {
    const devShortcut = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu',
      'Programs', 'Spacron (Development).lnk');
    if (fs.existsSync(devShortcut)) shortcuts.push(devShortcut);
  }

  for (const shortcut of shortcuts) {
    try {
      const details = shell.readShortcutLink(shortcut);
      if (path.normalize(details.target).toLowerCase() !== executable) continue;
      if (!app.isPackaged && details.args !== `"${appRoot}"`) continue;
      if (details.icon?.toLowerCase() === iconPath.toLowerCase() && details.iconIndex === 0) continue;
      if (!shell.writeShortcutLink(shortcut, 'update', {
        target: details.target,
        icon: iconPath,
        iconIndex: 0,
      })) {
        console.warn('[taskbar] Could not update the Spacron shortcut icon.');
      }
    } catch (error) {
      console.warn('[taskbar] Could not read or update a shortcut.', error);
    }
  }
}

export function configureWindowsTaskbarIdentity(window: BrowserWindow, appRoot: string, themedIconPath: string): void {
  if (process.platform !== 'win32') return;

  const packaged = app.isPackaged;
  const hasThemedIcon = fs.existsSync(themedIconPath);
  window.setAppDetails({
    appId: packaged ? APP_ID : DEV_APP_ID,
    appIconPath: hasThemedIcon
      ? themedIconPath
      : packaged ? process.execPath : path.join(appRoot, 'src-tauri', 'icons', 'icon.ico'),
    relaunchDisplayName: packaged ? 'Spacron' : 'Spacron (Development)',
    relaunchCommand: packaged ? `"${process.execPath}"` : `"${process.execPath}" "${appRoot}"`,
  });
  if (hasThemedIcon) {
    try {
      updateTaskbarShortcuts(themedIconPath, appRoot);
    } catch (error) {
      console.warn('[taskbar] Could not check pinned shortcuts.', error);
    }
  }
}

export function configureWindowsNotificationIdentity(appRoot: string): void {
  if (process.platform !== 'win32') return;
  app.setAppUserModelId(app.isPackaged ? APP_ID : DEV_APP_ID);
  if (app.isPackaged) return;

  // Installed builds already get a Start Menu shortcut from NSIS.
  app.setToastActivatorCLSID(DEV_TOAST_ACTIVATOR);
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const shortcut = path.join(programs, 'Spacron (Development).lnk');
  try {
    fs.mkdirSync(programs, { recursive: true });
    const saved = shell.writeShortcutLink(shortcut, {
      target: process.execPath,
      cwd: appRoot,
      args: `"${appRoot}"`,
      description: 'Spacron development app',
      icon: path.join(appRoot, 'src-tauri', 'icons', 'icon.ico'),
      iconIndex: 0,
      appUserModelId: DEV_APP_ID,
      toastActivatorClsid: DEV_TOAST_ACTIVATOR,
    });
    if (!saved) console.warn('[notifications] Could not register the Spacron development shortcut.');
  } catch (error) {
    console.warn('[notifications] Could not register the Spacron development shortcut.', error);
  }
}
