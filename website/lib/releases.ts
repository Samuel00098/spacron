import { getChangelogContent, parseChangelog } from './changelog';

const REPO = 'Samuel00098/spacron-releases';

/**
 * The version the site shows: the top entry of CHANGELOG.md, so it always
 * matches the changelog page. The latest published release is only a fallback;
 * it lags behind while a new release is still building.
 */
export async function latestVersion(): Promise<string | null> {
  const [newest] = parseChangelog(await getChangelogContent());
  if (newest) return newest.version;
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'spacron-website' },
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const { tag_name } = await response.json();
    return typeof tag_name === 'string' ? tag_name.replace(/^v/, '') : null;
  } catch {
    return null;
  }
}

type Release = {
  tag_name: string;
  assets: { name?: string; browser_download_url?: string }[];
};

export type Platform = 'windows' | 'windows-arm64' | 'mac' | 'linux' | 'linux-arm64' | 'android';

export const PLATFORMS: readonly Platform[] = ['windows', 'windows-arm64', 'mac', 'linux', 'linux-arm64', 'android'];

/**
 * Candidate installer filenames for `platform` and `version`, ordered newest
 * (Electron / electron-builder, v5.2+) first and legacy Tauri names second.
 */
function candidateNamesFor(platform: Platform, version: string): string[] {
  switch (platform) {
    case 'android':
      return ['spacron-mobile.apk'];
    case 'windows':
      return [`Spacron-Setup-${version}-x64.exe`, `Spacron_${version}_x64-setup.exe`];
    case 'windows-arm64':
      return [`Spacron-Setup-${version}-arm64.exe`, `Spacron_${version}_arm64-setup.exe`];
    case 'mac':
      return [`Spacron-${version}-arm64.dmg`, `Spacron_${version}_aarch64.dmg`];
    case 'linux':
      return [
        `Spacron-${version}-linux-x64.AppImage`,
        `Spacron-${version}-linux-x86_64.AppImage`,
        `Spacron_${version}_amd64.AppImage`,
      ];
    case 'linux-arm64':
      return [
        `Spacron-${version}-linux-arm64.AppImage`,
        `Spacron-${version}-linux-aarch64.AppImage`,
      ];
  }
}

/**
 * Where to try, in order. Windows on ARM falls back to the x64 installer, which
 * Windows runs under its built-in emulation, so an ARM laptop always gets a
 * working download even from a release that predates the native ARM64 build.
 */
const LOOKUP_ORDER: Record<Platform, readonly Platform[]> = {
  android: ['android'],
  windows: ['windows'],
  'windows-arm64': ['windows-arm64', 'windows'],
  mac: ['mac'],
  linux: ['linux'],
  'linux-arm64': ['linux-arm64'],
};

async function recentReleases(): Promise<Release[]> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, {
    headers: { 'User-Agent': 'spacron-website', Accept: 'application/vnd.github+json' },
    next: { revalidate: 300 },
  });
  if (!res.ok) return [];
  return (await res.json()) as Release[];
}

/**
 * The newest installer that actually exists for `platform`. Each platform is
 * resolved on its own: while a release is still building its assets land one
 * job at a time, so "the newest release with any asset" would send the other
 * platforms to files that are not there yet.
 */
export async function latestDownloadUrl(platform: Platform): Promise<string | null> {
  const releases = await recentReleases();
  for (const candidate of LOOKUP_ORDER[platform]) {
    for (const release of releases) {
      const version = release.tag_name.replace(/^v/, '');
      const names = candidateNamesFor(candidate, version);
      for (const name of names) {
        const asset = release.assets?.find((a) => a.name === name);
        if (asset) {
          return asset.browser_download_url ?? `https://github.com/${REPO}/releases/download/${release.tag_name}/${name}`;
        }
      }
      // Fallback for macOS DMG naming variations (e.g. Spacron-5.2.6.dmg).
      if (candidate === 'mac') {
        const dmg = release.assets?.find((a) => a.name?.endsWith('.dmg'));
        if (dmg?.name) {
          return dmg.browser_download_url ?? `https://github.com/${REPO}/releases/download/${release.tag_name}/${dmg.name}`;
        }
      }
    }
  }
  return null;
}
