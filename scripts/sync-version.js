import { readFileSync, writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;

// Check CHANGELOG.md has an entry for this version.
// The changelog in this repo uses headings like [v0.2.2], but we also accept
// bare [0.2.2] to avoid brittle version-hook failures.
const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
if (!changelog.includes(`[${version}]`) && !changelog.includes(`[v${version}]`)) {
  console.error(`\n  ✗ CHANGELOG.md has no entry for v${version}`);
  console.error(`  Add a [v${version}] section to CHANGELOG.md before releasing.\n`);
  process.exit(1);
}

// Keep the bundled server, opener, and daemon on the same release as the desktop app.
for (const manifest of ['src-tauri/Cargo.toml', 'src-tauri/server/Cargo.toml', 'src-tauri/opener/Cargo.toml', 'src-tauri/daemon/Cargo.toml']) {
  const cargoToml = resolve(root, manifest);
  const cargo = readFileSync(cargoToml, 'utf8');
  const updated = cargo.replace(/^version = ".*"/m, `version = "${version}"`);
  writeFileSync(cargoToml, updated);
}

console.log(`synced version ${version} → all workspace Cargo manifests`);
