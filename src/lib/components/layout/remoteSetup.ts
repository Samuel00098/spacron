/**
 * Pure helpers for the "Set up a remote VPS" wizard (RemoteSetupWizard.tsx).
 * Kept out of the component so the rules are unit-testable and shared if the
 * wizard ever grows a second entry point.
 */

/** OS the target server runs — the deploy supervisor differs per platform. */
export type DeployPlatform = 'linux' | 'linux-arm64' | 'macos' | 'windows';

export const DEPLOY_PLATFORMS: DeployPlatform[] = ['linux', 'linux-arm64', 'macos', 'windows'];

/** Display name for a deploy platform — proper nouns ("Windows", "macOS"),
 *  never the raw enum value, everywhere the wizard shows one. */
export function platformLabel(p: DeployPlatform): string {
  return p === 'macos' ? 'macOS' : p === 'windows' ? 'Windows' : p === 'linux-arm64' ? 'Linux (ARM)' : 'Linux';
}

export interface DeployInput {
  host: string;
  username: string;
  sshPort: number;
  keyPath: string;
  workspace: string;
  serverPort: number;
  platform: DeployPlatform;
}

/** Result of `remote_deploy_vps` — the connection coordinates to save. */
export interface DeployResult {
  host: string;
  port: number;
  url: string;
  token: string;
}

/** Result of `remote_server_binary_status` — can we deploy to this OS at all? */
export interface ServerBinaryStatus {
  available: boolean;
  path: string | null;
  detail: string | null;
  downloadable: boolean;
}

/** Result of `remote_download_server`. */
export interface ServerDownloadResult {
  path: string;
  bytes: number;
  source: string;
}

/**
 * What the wizard should say about the server binary for `platform`.
 *
 * Kept pure and separate from the component because it is the one piece of
 * this flow with real branching: four states, and the wrong one either hides a
 * blocker until the deploy fails or nags about a binary that is already there.
 * `null` status = not checked yet (or checking), which deliberately renders
 * nothing rather than a scary placeholder.
 */
export type BinaryNotice =
  | { kind: 'none' }
  | { kind: 'ready'; text: string }
  | { kind: 'download'; text: string; action: string }
  | { kind: 'blocked'; text: string };

export function binaryNotice(
  platform: DeployPlatform,
  status: ServerBinaryStatus | null,
  hostOs: DeployPlatform | null,
): BinaryNotice {
  if (!status) return { kind: 'none' };
  const os = platformLabel(platform);
  if (status.available) {
    // Deploying to the OS you are running is the ordinary case and needs no
    // commentary; a cross-OS deploy that *is* ready is worth confirming,
    // because the user was probably just told it wasn't.
    if (hostOs && hostOs === platform) return { kind: 'none' };
    return { kind: 'ready', text: `A ${os} server build is ready on this machine.` };
  }
  if (status.downloadable) {
    return {
      kind: 'download',
      text: `This app ships the ${hostOs ? platformLabel(hostOs) : 'host'} build of the server. Deploying to ${os} needs the ${os} build. Download it once and it stays on this machine.`,
      action: `Get the ${os} server`,
    };
  }
  return {
    kind: 'blocked',
    text:
      status.detail ??
      `No ${os} server build is available on this machine, and there is no published build to download.`,
  };
}

export function validateHost(value: string): string | null {
  const host = value.trim();
  if (!host) return 'Host is required.';
  if (host.length > 255 || !/^[A-Za-z0-9._-]+$/.test(host)) {
    return 'Host may only contain letters, digits, dots, dashes and underscores.';
  }
  return null;
}

export function validateServerSettings(input: Pick<DeployInput, 'workspace' | 'serverPort'>): string | null {
  const workspace = input.workspace.trim();
  if (!workspace) return 'Workspace folder is required.';
  if (workspace.length > 64 || !/^[A-Za-z0-9_-]+$/.test(workspace)) {
    return 'Workspace folder may only contain letters, digits, dashes and underscores.';
  }
  if (!Number.isInteger(input.serverPort) || input.serverPort < 1 || input.serverPort > 65535) {
    return 'Server port must be between 1 and 65535.';
  }
  return null;
}

/** Returns an error message, or null when the input is safe to send. */
export function validateDeployInput(input: DeployInput): string | null {
  const username = input.username.trim();

  const hostProblem = validateHost(input.host);
  if (hostProblem) return hostProblem;
  if (!username) return 'SSH username is required.';
  if (username.length > 64 || !/^[A-Za-z0-9._-]+$/.test(username)) {
    return 'Username may only contain letters, digits, dots, dashes and underscores.';
  }
  const serverProblem = validateServerSettings(input);
  if (serverProblem) return serverProblem;
  if (!Number.isInteger(input.sshPort) || input.sshPort < 1 || input.sshPort > 65535) {
    return 'SSH port must be between 1 and 65535.';
  }
  if (!DEPLOY_PLATFORMS.includes(input.platform)) {
    return 'Choose a server platform (Linux, macOS or Windows).';
  }
  return null;
}

/** The `/pty` WebSocket endpoint the client dials for a deployed server. */
export function deployServerUrl(host: string, serverPort: number): string {
  return `ws://${host.trim()}:${serverPort}/pty`;
}

/** A fresh server token: 48 hex characters. */
export function newServerToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const SERVER_DOWNLOAD = 'https://github.com/Samuel00098/spacron-releases/releases/latest/download/spacron-server';

/**
 * The command a user pastes on their own Linux server to set it up without SSH.
 * It uses the same folder, token file and `@reboot` entry as `build_linux_script`
 * in remote_deploy.rs, so either way of setting up can replace the other.
 * Callers must pass settings that `validateServerSettings` accepts.
 *
 * bash reads the script from stdin, so anything that might read stdin itself
 * is given /dev/null, or it would swallow the remaining lines.
 */
export function linuxSetupCommand({ workspace, serverPort, token }: { workspace: string; serverPort: number; token: string }): string {
  return `bash <<'SPACRON'
set -eu
S=""; [ "$(id -u)" = 0 ] || S=sudo
case "$(uname -m)" in
  x86_64) A=x86_64 ;;
  aarch64|arm64) A=aarch64 ;;
  *) echo "This processor is not supported: $(uname -m)"; exit 1 ;;
esac
command -v apt-get >/dev/null || { echo "This command needs Ubuntu or Debian."; exit 1; }

echo "Installing what Spacron needs..."
$S apt-get update -qq </dev/null
$S env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates cron procps libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 librsvg2-2 libsecret-1-0 libsoup-3.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good </dev/null >/dev/null

command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
$S tailscale status >/dev/null 2>&1 </dev/null || $S tailscale up </dev/null

echo "Downloading the Spacron server..."
D="$HOME/.spacron-server"
mkdir -p "$D" "$HOME/${workspace}"
cd "$D"
U="${SERVER_DOWNLOAD}-$A-unknown-linux-gnu"
curl -fsSL "$U" -o new
SUM="$(curl -fsSL "$U.sha256" | cut -c1-64)"
echo "$SUM  new" | sha256sum -c --quiet - || { rm -f new; echo "The download was damaged. Run this again."; exit 1; }
chmod +x new
mv -f new spacron-server

umask 077
echo "SPACRON_TOKEN=${token}" > env
chmod 600 env
printf '%s\\n' '#!/bin/sh' 'cd "$HOME/.spacron-server"' 'exec env "$(cat env)" "$HOME/.spacron-server/spacron-server" --workspace "$HOME/${workspace}" --port ${serverPort} --auto-commit-ms 300000 >> server.log 2>&1' > start.sh
chmod 700 start.sh
CRON="$(crontab -l 2>/dev/null | grep -v spacron-server || true)"
printf '%s\\n' "$CRON" '@reboot sleep 5 && "$HOME/.spacron-server/start.sh"' | crontab -

pkill -f "$D/spacron-server" 2>/dev/null || true
sleep 1
umask 022
nohup "$D/start.sh" >/dev/null 2>&1 </dev/null &
sleep 3
pgrep -f "$D/spacron-server" >/dev/null || { echo "The server did not start:"; tail -n 20 server.log; exit 1; }
echo
echo "Done. Enter this address in Spacron: $($S tailscale ip -4 </dev/null | head -n 1)"
SPACRON`;
}
