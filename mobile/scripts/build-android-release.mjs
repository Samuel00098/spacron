import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_CERT_DN = 'CN=Spacron';
const EXPECTED_CERT_SHA256 = '2734fa059c4dbfbc10ecfd5e51b0ea4d3b29d4286a0765ff4947cc3f8eec6135';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = resolve(scriptDir, '..');
const appJsonPath = join(mobileDir, 'app.json');
const pkgJsonPath = join(mobileDir, 'package.json');
const gradleFilePath = join(mobileDir, 'android', 'app', 'build.gradle');
const apkPath = join(mobileDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const metadataPath = join(mobileDir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'output-metadata.json');

const args = process.argv.slice(2);
const verifyOnly = args.includes('--verify-only');
const archArg = args.find((arg) => arg.startsWith('--archs='));
const archs = archArg ? archArg.slice('--archs='.length).trim() : 'arm64-v8a,x86_64';

function fail(message) {
  console.error(`\n[spacron-mobile] ${message}\n`);
  process.exit(1);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function findApksigner() {
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
      : null,
    process.platform === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : null,
    join(homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);

  const binName = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner';

  for (const sdkRoot of sdkRoots) {
    const buildToolsDir = join(sdkRoot, 'build-tools');
    if (!existsSync(buildToolsDir)) continue;
    const versions = readdirSync(buildToolsDir).sort().reverse();
    for (const ver of versions) {
      const candidate = join(buildToolsDir, ver, binName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveGradleWorkingDir() {
  if (process.platform === 'win32') {
    const shortJunction = 'C:\\sw';
    if (existsSync(shortJunction)) {
      try {
        if (realpathSync(shortJunction).toLowerCase() === realpathSync(mobileDir).toLowerCase()) {
          return join(shortJunction, 'android');
        }
      } catch {
        // Fall through to mobileDir check.
      }
    }
    if (mobileDir.length > 45) {
      fail(
        `Windows path "${mobileDir}" is too long for Android NDK/Ninja (>260 char object paths).\n` +
          `Create a short junction once and re-run:\n  cmd /c mklink /J C:\\sw "${mobileDir}"`,
      );
    }
  }
  return join(mobileDir, 'android');
}

function syncBuildGradleVersion(versionName, versionCode) {
  if (!existsSync(gradleFilePath)) {
    fail(`Missing ${gradleFilePath}. Run "npx expo prebuild --platform android" inside mobile/ first.`);
  }
  const original = readFileSync(gradleFilePath, 'utf8');
  let updated = original.replace(/\bversionCode\s+\d+/, `versionCode ${versionCode}`);
  updated = updated.replace(/\bversionName\s+"[^"]*"/, `versionName "${versionName}"`);

  if (!new RegExp(`\\bversionCode\\s+${versionCode}\\b`).test(updated) || !updated.includes(`versionName "${versionName}"`)) {
    fail(`Could not locate versionCode / versionName inside ${gradleFilePath}.`);
  }

  if (updated !== original) {
    writeFileSync(gradleFilePath, updated, 'utf8');
    console.log(`[spacron-mobile] Synced android/app/build.gradle → ${versionName} (${versionCode})`);
  }
}

function verifyBuiltApk(expectedVersionName, expectedVersionCode) {
  if (!existsSync(apkPath)) {
    fail(`Expected APK not found at ${apkPath}`);
  }
  if (!existsSync(metadataPath)) {
    fail(`Expected build metadata not found at ${metadataPath}`);
  }

  const meta = readJson(metadataPath);
  const elem = meta.elements?.[0];
  if (!elem || elem.versionName !== expectedVersionName || elem.versionCode !== expectedVersionCode) {
    fail(
      `APK metadata mismatch: got ${elem?.versionName} (${elem?.versionCode}), ` +
        `expected ${expectedVersionName} (${expectedVersionCode}).`,
    );
  }

  const apksigner = findApksigner();
  if (!apksigner) {
    fail('Could not find apksigner in Android SDK build-tools to verify the release signature.');
  }

  const output =
    process.platform === 'win32'
      ? execFileSync('cmd.exe', ['/c', apksigner, 'verify', '--print-certs', apkPath], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : execFileSync(apksigner, ['verify', '--print-certs', apkPath], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

  if (output.includes('CN=Android Debug')) {
    fail('Refusing APK: it was signed with Android Debug keystore instead of the Spacron release key.');
  }
  if (!output.includes(EXPECTED_CERT_DN)) {
    fail(`Refusing APK: certificate DN did not contain "${EXPECTED_CERT_DN}".\n${output}`);
  }
  if (!output.toLowerCase().includes(EXPECTED_CERT_SHA256)) {
    fail(`Refusing APK: certificate SHA-256 did not match ${EXPECTED_CERT_SHA256}.\n${output}`);
  }

  const sizeMb = (statSync(apkPath).size / (1024 * 1024)).toFixed(2);
  console.log(`\n[spacron-mobile] Verified signed release APK:`);
  console.log(`  File:    ${apkPath} (${sizeMb} MB)`);
  console.log(`  Version: ${expectedVersionName} (versionCode ${expectedVersionCode})`);
  console.log(`  Signer:  ${EXPECTED_CERT_DN} (${EXPECTED_CERT_SHA256.slice(0, 12)}...)`);
  console.log(`\nUpload to GitHub release as spacron-mobile.apk:`);
  console.log(`  gh release upload v<desktop-version> "${apkPath}#spacron-mobile.apk" --repo Samuel00098/spacron-releases --clobber\n`);
}

// 1. Validate versions across mobile/app.json and mobile/package.json.
const appJson = readJson(appJsonPath);
const pkgJson = readJson(pkgJsonPath);
const versionName = appJson.expo?.version;
const versionCode = appJson.expo?.android?.versionCode;

if (!versionName || typeof versionCode !== 'number') {
  fail('mobile/app.json must define expo.version and numeric expo.android.versionCode.');
}
if (pkgJson.version !== versionName) {
  fail(`Version mismatch: mobile/app.json has "${versionName}" but mobile/package.json has "${pkgJson.version}".`);
}

if (verifyOnly) {
  verifyBuiltApk(versionName, versionCode);
  process.exit(0);
}

// 2. Require release keystore + password before running Gradle (never silently fall back to debug.keystore).
const signingDir = join(homedir(), '.spacron-signing');
const keystorePath = process.env.SPACRON_KEYSTORE_PATH || join(signingDir, 'spacron-release.p12');
const passwordFile = process.env.SPACRON_KEYSTORE_PASSWORD_FILE || join(signingDir, 'password.txt');
const keyAlias = process.env.SPACRON_KEY_ALIAS || 'spacron';

if (!existsSync(keystorePath)) {
  fail(`Missing release keystore at ${keystorePath}. Refusing to build with debug.keystore.`);
}
let password = process.env.SPACRON_KEYSTORE_PASSWORD?.trim() || '';
if (!password) {
  if (!existsSync(passwordFile)) {
    fail(`Missing keystore password file at ${passwordFile} (or set SPACRON_KEYSTORE_PASSWORD).`);
  }
  password = readFileSync(passwordFile, 'utf8').trim();
}
if (!password) {
  fail(`Keystore password in ${passwordFile} is empty.`);
}

// 3. Keep gitignored android/app/build.gradle aligned with mobile/app.json.
syncBuildGradleVersion(versionName, versionCode);

// 4. Build signed release APK via Gradle (using C:\sw\android junction on Windows when present).
const gradleDir = resolveGradleWorkingDir();
const gradleCmd = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
const gradleArgs = [
  'assembleRelease',
  `-PreactNativeArchitectures=${archs}`,
  `-Pandroid.injected.signing.store.file=${keystorePath}`,
  `-Pandroid.injected.signing.store.password=${password}`,
  `-Pandroid.injected.signing.key.alias=${keyAlias}`,
  `-Pandroid.injected.signing.key.password=${password}`,
  '--no-daemon',
];

console.log(`[spacron-mobile] Building Spacron Android ${versionName} (${versionCode}) for [${archs}] in ${gradleDir}...`);
const res =
  process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/c', gradleCmd, ...gradleArgs], { cwd: gradleDir, stdio: 'inherit' })
    : spawnSync(gradleCmd, gradleArgs, { cwd: gradleDir, stdio: 'inherit' });

if (res.error) {
  fail(`Failed to launch Gradle: ${res.error.message}`);
}
if (res.status !== 0) {
  fail(`Gradle assembleRelease failed with exit code ${res.status}.`);
}

// 5. Verify output metadata and release certificate before declaring success.
verifyBuiltApk(versionName, versionCode);
