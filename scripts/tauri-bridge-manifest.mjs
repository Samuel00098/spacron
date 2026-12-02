// Builds the latest.json that already-installed Tauri builds poll, so they can
// update into the Electron app. Usage: <tag> <dir of .sig files> <output>
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [tag, sigDir, output] = process.argv.slice(2);
if (!tag || !sigDir || !output) {
  throw new Error('usage: tauri-bridge-manifest.mjs <tag> <sig-dir> <output>');
}
const version = tag.replace(/^v/, '');
const v = version.replaceAll('.', '\\.');

// Windows deliberately lists only the NSIS keys: an old MSI install cannot be
// replaced in place by the Electron installer.
const targets = [
  [`^Spacron-Setup-${v}-x64\\.exe$`, ['windows-x86_64-nsis']],
  [`^Spacron-Setup-${v}-arm64\\.exe$`, ['windows-aarch64-nsis']],
  ['^Spacron_aarch64\\.app\\.tar\\.gz$', ['darwin-aarch64', 'darwin-aarch64-app']],
];
for (const [arch, names] of [['x86_64', '(x86_64|amd64|x64)'], ['aarch64', '(aarch64|arm64)']]) {
  const base = `^Spacron-${v}-linux-${names}`;
  targets.push(
    [`${base}\\.AppImage$`, [`linux-${arch}`, `linux-${arch}-appimage`]],
    [`${base}\\.deb$`, [`linux-${arch}-deb`]],
    [`${base}\\.rpm$`, [`linux-${arch}-rpm`]],
  );
}

const signed = readdirSync(sigDir)
  .filter((name) => name.endsWith('.sig'))
  .map((name) => name.slice(0, -4));
const platforms = {};
for (const [pattern, keys] of targets) {
  const matches = signed.filter((name) => new RegExp(pattern).test(name));
  if (matches.length !== 1) {
    throw new Error(`expected one signature matching ${pattern}, found ${matches.length}`);
  }
  const [file] = matches;
  const signature = readFileSync(join(sigDir, `${file}.sig`), 'utf8').trim();
  if (!Buffer.from(signature, 'base64').toString('utf8').startsWith('untrusted comment:')) {
    throw new Error(`${file}.sig is not a Tauri updater signature`);
  }
  const url = `https://github.com/Samuel00098/spacron-releases/releases/download/${tag}/${file}`;
  for (const key of keys) platforms[key] = { signature, url };
}

// The update card in installed builds lists the release's changes from here.
const notes = execFileSync(
  process.execPath,
  [fileURLToPath(new URL('./release-notes.js', import.meta.url)), tag],
  { encoding: 'utf8' },
).trim();

writeFileSync(output, `${JSON.stringify({ version, notes, platforms }, null, 2)}\n`);
console.log(`wrote ${output} with ${Object.keys(platforms).length} platform keys`);
