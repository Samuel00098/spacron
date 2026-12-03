import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export async function prepareWindowsDevElectron(executable, appRoot) {
  if (process.platform !== 'win32') return executable;

  // Explorer can fall back to the executable icon for an unpinned dev window.
  // Windows mode controls the taskbar independently of the app theme.
  const { stdout } = spawnSync('reg.exe', [
    'query',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
    '/v',
    'SystemUsesLightTheme',
  ], { encoding: 'utf8', windowsHide: true });
  const systemIsLight = /\bSystemUsesLightTheme\s+REG_DWORD\s+0x1\b/i.test(stdout ?? '');
  const iconPath = path.join(appRoot, 'static', systemIsLight ? 'icon-dark.ico' : 'icon.ico');

  const { size, mtimeMs } = fs.statSync(executable);
  const icon = fs.readFileSync(iconPath);
  const key = createHash('sha256').update(`spacron-v1:${size}:${mtimeMs}:`).update(icon).digest('hex').slice(0, 16);
  const sourceDir = path.dirname(executable);
  const runtimeDir = path.join(path.dirname(sourceDir), `spacron-dev-${key}`);
  // Electron identifies an unpackaged Windows runtime by the executable basename.
  const brandedExecutable = path.join(runtimeDir, 'electron.exe');
  if (fs.existsSync(brandedExecutable)) return brandedExecutable;

  const { NtExecutable, NtExecutableResource, Data, Resource } = await import('resedit');
  const image = NtExecutable.from(fs.readFileSync(executable), { ignoreCert: true });
  const resources = NtExecutableResource.from(image);
  const icons = Data.IconFile.from(icon).icons.map(({ data }) => data);
  for (const { id, lang } of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
  }
  for (const version of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of version.getAllLanguagesForStringValues()) {
      version.setStringValues(language, { FileDescription: 'Spacron', ProductName: 'Spacron' });
    }
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(image);

  // Keep the stock Electron runtime intact. Publish the branded executable
  // only after its adjacent runtime files are available.
  fs.cpSync(sourceDir, runtimeDir, {
    recursive: true,
    filter: (source) => source !== executable,
  });
  const staged = path.join(runtimeDir, `electron-${process.pid}.tmp`);
  try {
    fs.writeFileSync(staged, Buffer.from(image.generate()));
    try {
      fs.renameSync(staged, brandedExecutable);
    } catch (error) {
      if (!fs.existsSync(brandedExecutable)) throw error;
    }
  } finally {
    fs.rmSync(staged, { force: true });
  }
  return brandedExecutable;
}
