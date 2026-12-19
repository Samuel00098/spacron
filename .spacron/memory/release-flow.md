# Cutting a release

Reconstructed from git history on 2026-08-23 while tagging v1.0.0; there is no
checklist doc, so this is it.

## Shape of the history

Feature commits land first (`feat(...)`, `fix(...)`, `perf: ...`), then a
**separate `Release vX.Y.Z` commit** touching these files:

    CHANGELOG.md  package.json  package-lock.json
    src-tauri/Cargo.lock  src-tauri/{.,server,opener,daemon}/Cargo.toml

`npm version` leaves the four `Cargo.toml` files already staged.

The annotated tag `vX.Y.Z` points at that commit. Don't fold the release commit
into a feature commit — every prior release keeps them apart.

## The steps

1. Write the CHANGELOG entry **first**. `scripts/sync-version.js` hard-fails if
   `CHANGELOG.md` has no `[vX.Y.Z]` (or `[X.Y.Z]`) heading, which is the gate
   that stops a version bump with no notes.
2. `npm version X.Y.Z --no-git-tag-version`. The `--no-git-tag-version` matters:
   plain `npm version` wants a clean tree and makes its own commit+tag with the
   wrong message shape. The `version` lifecycle script still runs, syncing
   the four `Cargo.toml` files.
3. **`cd src-tauri && cargo metadata --format-version 1 --offline > /dev/null`**
   to refresh `Cargo.lock`. This is the easy one to miss — `sync-version.js`
   does not touch the lock and CI does not build `--locked`, so nothing fails
   and the release ships a lock disagreeing with its own manifest. That is
   exactly what happened through the whole of v0.9.3 (see the v0.9.4 notes).
4. Commit those files as `Release vX.Y.Z`, `git tag -a vX.Y.Z`, push the
   branch and the tag separately.

## Before you tag

`npm run check`, `npm test`, and **`cargo test --lib`** — the Rust suite is the
one nothing else runs for you, and it has been red on `main` before without
anyone noticing (a fixture pinned to a literal date aged out of a 7-day filter).
`cargo check --all-targets` should be warning-free too.

## What the tag builds (Electron, since v5.2.0)

`release.yml` creates a draft in `spacron-releases`, builds every platform, and
only marks it Latest when all succeed. It does not run check or test.
Old Tauri installs migrate through the `latest.json` written by
`scripts/tauri-bridge-manifest.mjs`, so the Tauri signing secrets stay needed.

## Android APK (manual, not built by CI)

- Mobile has its own version sequence (1.0.0, 1.0.1, ...), not the desktop's:
  set `version` in `mobile/app.json` + `mobile/package.json` and bump
  `android.versionCode` (major*10000 + minor*100 + patch; 1.0.0 is 10000).
- Always build with `npm run build:android:release` inside `mobile/` (runs
  `mobile/scripts/build-android-release.mjs`): it syncs gitignored
  `mobile/android/app/build.gradle`, uses the `C:\sw\android` junction on
  Windows, requires `~/.spacron-signing/spacron-release.p12` (never silently
  falling back to `debug.keystore`), and verifies the resulting APK with
  `apksigner` (`CN=Spacron`).
- Upload it to the release as `spacron-mobile.apk`; the `latest/download` link
  depends on that name.

## Changelog voice

Look at the file, not at generic keep-a-changelog advice. Each release opens
with a narrative paragraph naming what the release is *about*, then
Added/Changed/Removed/Fixed (and Security where it applies) with a **bolded
lead-in** per bullet and a dense paragraph of real rationale — the numbers
behind a perf claim, why the obvious alternative was rejected, what is
load-bearing. Internal-only items are in scope (`Cargo.lock` bookkeeping, a
rotted test) when they explain something.

Note: the marketing site's `/changelog` renders this exact file, so it is
release notes and public copy at once.
