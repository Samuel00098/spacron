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

/** The kinds of server the pasted command can set up. It works out the processor itself. */
export type CommandOs = 'linux' | 'macos' | 'windows';

export interface SetupCommandInput {
  workspace: string;
  serverPort: number;
  token: string;
}

/** The command to paste on a server of this kind. */
export function setupCommand(os: CommandOs, input: SetupCommandInput): string {
  return os === 'windows' ? windowsSetupCommand(input) : os === 'macos' ? macosSetupCommand(input) : linuxSetupCommand(input);
}

/**
 * The command a user pastes on their own Linux server to set it up without SSH.
 * It uses the same folder, token file and `@reboot` entry as `build_linux_script`
 * in remote_deploy.rs, so either way of setting up can replace the other.
 * Callers must pass settings that `validateServerSettings` accepts.
 *
 * bash reads the script from stdin, so anything that might read stdin itself
 * is given /dev/null, or it would swallow the remaining lines.
 *
 * The published server needs glibc 2.34 or newer and libdbus, nothing from
 * GTK. Running `--help` before installing it catches a system that lacks them.
 */
export function linuxSetupCommand({ workspace, serverPort, token }: SetupCommandInput): string {
  return `bash <<'SPACRON'
set -eu
S=""; [ "$(id -u)" = 0 ] || S=sudo
case "$(uname -m)" in
  x86_64) A=x86_64 ;;
  aarch64|arm64) A=aarch64 ;;
  *) echo "This processor is not supported: $(uname -m)"; exit 1 ;;
esac

echo "Installing what Spacron needs..."
C=""; command -v curl >/dev/null || C=curl
if command -v apt-get >/dev/null; then
  $S apt-get update -qq </dev/null
  $S env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $C ca-certificates git cron procps libdbus-1-3 libgcc-s1 </dev/null >/dev/null
elif command -v dnf >/dev/null; then
  $S dnf install -y -q $C ca-certificates git cronie procps-ng dbus-libs libgcc </dev/null >/dev/null
elif command -v zypper >/dev/null; then
  $S zypper -n -q install $C ca-certificates git cron procps libdbus-1-3 libgcc_s1 </dev/null >/dev/null
elif command -v pacman >/dev/null; then
  $S pacman -Sy --needed --noconfirm $C ca-certificates git cronie procps-ng dbus gcc-libs </dev/null >/dev/null
else
  for X in curl git crontab pgrep; do
    command -v $X >/dev/null || { echo "Install $X, then run this again."; exit 1; }
  done
fi
# Some systems install cron without turning it on.
for X in cron crond cronie; do
  $S systemctl enable --now $X >/dev/null 2>&1 </dev/null && break
done

command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
$S systemctl enable --now tailscaled >/dev/null 2>&1 </dev/null || true
$S tailscale status >/dev/null 2>&1 </dev/null || $S tailscale up </dev/null
IP="$($S tailscale ip -4 2>/dev/null </dev/null | head -n 1 || true)"
[ -n "$IP" ] || { echo "Tailscale did not finish signing in. Run this again."; exit 1; }

if command -v firewall-cmd >/dev/null && $S firewall-cmd --state >/dev/null 2>&1 </dev/null; then
  $S firewall-cmd --permanent --add-rich-rule="rule family='ipv4' source address='100.64.0.0/10' port port='${serverPort}' protocol='tcp' accept" >/dev/null 2>&1 </dev/null || true
  $S firewall-cmd --reload >/dev/null 2>&1 </dev/null || true
elif command -v ufw >/dev/null && $S env LC_ALL=C ufw status 2>/dev/null </dev/null | grep -q '^Status: active'; then
  $S ufw allow in on tailscale0 to any port ${serverPort} proto tcp comment 'Spacron Server' >/dev/null 2>&1 </dev/null || true
fi

echo "Downloading the Spacron server..."
D="$HOME/.spacron-server"
mkdir -p "$D" "$HOME/${workspace}"
cd "$D"
U="${SERVER_DOWNLOAD}-$A-unknown-linux-gnu"
curl -fsSL "$U" -o new
SUM="$(curl -fsSL "$U.sha256" | cut -c1-64)"
echo "$SUM  new" | sha256sum -c --quiet - || { rm -f new; echo "The download was damaged. Run this again."; exit 1; }
chmod +x new
./new --help >/dev/null 2>&1 </dev/null || { rm -f new; echo "The Spacron server cannot run on this Linux system. It needs glibc 2.34 or newer."; exit 1; }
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
echo "Done. Enter this address in Spacron: $IP"
SPACRON`;
}

/**
 * The same for a Mac. Tailscale is an app there, so the user installs it first.
 * Uses the same LaunchAgent as `build_macos_script`: the server starts when that
 * Mac user signs in. Only Apple silicon builds of the server are published.
 */
export function macosSetupCommand({ workspace, serverPort, token }: SetupCommandInput): string {
  return `bash <<'SPACRON'
set -eu
[ "$(uname -s)" = Darwin ] || { echo "This command is for a Mac."; exit 1; }
[ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] || { echo "Spacron's server needs a Mac with an Apple chip (M1 or newer)."; exit 1; }
T="$(command -v tailscale || true)"
[ -n "$T" ] || T=/Applications/Tailscale.app/Contents/MacOS/Tailscale
IP="$("$T" ip -4 2>/dev/null </dev/null | head -n 1 || true)"
[ -n "$IP" ] || { echo "Install Tailscale on this Mac, sign in, then run this again."; exit 1; }

echo "Downloading the Spacron server..."
D="$HOME/.spacron-server"
mkdir -p "$D" "$HOME/${workspace}" "$HOME/Library/LaunchAgents"
cd "$D"
U="${SERVER_DOWNLOAD}-aarch64-apple-darwin"
curl -fsSL "$U" -o new
SUM="$(curl -fsSL "$U.sha256" | cut -c1-64)"
echo "$SUM  new" | shasum -a 256 -c - >/dev/null 2>&1 || { rm -f new; echo "The download was damaged. Run this again."; exit 1; }
chmod +x new
./new --help >/dev/null 2>&1 </dev/null || { rm -f new; echo "The Spacron server cannot run on this Mac. Try updating macOS."; exit 1; }

P="$HOME/Library/LaunchAgents/com.spacron.server.plist"
launchctl unload "$P" 2>/dev/null </dev/null || true
pkill -f "$D/spacron-server" 2>/dev/null || true
sleep 1
mv -f new spacron-server

umask 077
echo "SPACRON_TOKEN=${token}" > env
chmod 600 env
printf '%s\\n' '#!/bin/sh' 'cd "$HOME/.spacron-server"' 'exec env "$(cat env)" "$HOME/.spacron-server/spacron-server" --workspace "$HOME/${workspace}" --port ${serverPort} --auto-commit-ms 300000' > start.sh
chmod 700 start.sh
cat > "$P" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.spacron.server</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$D/start.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$D/server.log</string>
  <key>StandardErrorPath</key><string>$D/server.log</string>
</dict>
</plist>
PLIST
launchctl load "$P" </dev/null
sleep 3
pgrep -f "$D/spacron-server" >/dev/null || { echo "The server did not start:"; tail -n 20 server.log; exit 1; }
echo
echo "Done. Enter this address in Spacron: $IP"
SPACRON`;
}

/**
 * The same for Windows, pasted into PowerShell opened as administrator.
 *
 * It is one `& { }` block without blank lines, so a console that runs pasted
 * lines one by one still waits for the end. The task runs as the user who
 * pasted it (S4U: no password, no one signed in needed), so agents find that
 * user's own sign-ins. The firewall only lets Tailscale addresses in.
 * A new Windows Server lacks the Visual C++ runtime the server needs.
 * These task and firewall commands ignore $ErrorActionPreference, hence the
 * explicit -ErrorAction Stop.
 */
export function windowsSetupCommand({ workspace, serverPort, token }: SetupCommandInput): string {
  return `& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
  $me = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Open PowerShell with "Run as administrator", then paste this again.'; return }
  $ts = @((Get-Command tailscale -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source), "$env:ProgramFiles\\Tailscale\\tailscale.exe", "$env:ProgramFiles\\Tailscale IPN\\tailscale.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  $ip = $null
  if ($ts) { $ip = & { $ErrorActionPreference = 'Continue'; & $ts ip -4 2>$null } | Select-Object -First 1 }
  if (-not $ip) { Write-Host 'Install Tailscale on this computer, sign in, then paste this again.'; return }
  Write-Host 'Downloading the Spacron server...'
  $dir = Join-Path $env:USERPROFILE '.spacron-server'
  New-Item -ItemType Directory -Force -Path $dir, (Join-Path $env:USERPROFILE '${workspace}') | Out-Null
  $arch = if ("$env:PROCESSOR_ARCHITECTURE $env:PROCESSOR_ARCHITEW6432" -match 'ARM64') { 'aarch64' } else { 'x86_64' }
  $url = "${SERVER_DOWNLOAD}-$arch-pc-windows-msvc.exe"
  $new = Join-Path $dir 'new.exe'
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $new
  Invoke-WebRequest -UseBasicParsing -Uri "$url.sha256" -OutFile "$new.sha256"
  $sum = (Get-Content -Raw "$new.sha256").Trim().Split(' ')[0]
  Remove-Item "$new.sha256"
  if ((Get-FileHash -Algorithm SHA256 $new).Hash -ne $sum) { Remove-Item $new; Write-Host 'The download was damaged. Paste this again.'; return }
  if (-not (Test-Path "$env:SystemRoot\\System32\\vcruntime140.dll")) {
    Write-Host 'Installing the Microsoft Visual C++ runtime...'
    $vc = Join-Path $dir 'vc_redist.exe'
    Invoke-WebRequest -UseBasicParsing -Uri "https://aka.ms/vs/17/release/vc_redist.$(if ($arch -eq 'aarch64') { 'arm64' } else { 'x64' }).exe" -OutFile $vc
    $sig = Get-AuthenticodeSignature $vc
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { Remove-Item $vc; Write-Host 'The Microsoft download was damaged. Paste this again.'; return }
    Start-Process -FilePath $vc -ArgumentList '/install', '/quiet', '/norestart' -Wait
    Remove-Item $vc
  }
  & { $ErrorActionPreference = 'Continue'; & $new --help 2>&1 | Out-Null }
  if ($LASTEXITCODE -ne 0) { Remove-Item $new; Write-Host 'The Spacron server cannot run on this version of Windows.'; return }
  $exe = Join-Path $dir 'spacron-server.exe'
  if (Get-ScheduledTask -TaskName 'SpacronServer' -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName 'SpacronServer' }
  Get-Process -Name 'spacron-server' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
  Start-Sleep -Seconds 1
  Move-Item -Force $new $exe
  Set-Content -Path (Join-Path $dir 'env.txt') -Value 'SPACRON_TOKEN=${token}' -Encoding ascii
  $start = Join-Path $dir 'start.cmd'
  Set-Content -Path $start -Encoding ascii -Value @(
    '@echo off',
    'cd /d "%~dp0"',
    'for /f "usebackq delims=" %%i in ("env.txt") do set %%i',
    'for %%d in ("%~dp0..\\${workspace}") do "%~dp0spacron-server.exe" --workspace "%%~fd" --port ${serverPort} --auto-commit-ms 300000 >> server.log 2>&1'
  )
  $task = @{
    TaskName = 'SpacronServer'
    Action = New-ScheduledTaskAction -Execute $start
    Trigger = New-ScheduledTaskTrigger -AtStartup
    Principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType S4U
    Settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  }
  Register-ScheduledTask @task -Force -ErrorAction Stop | Out-Null
  Remove-NetFirewallRule -DisplayName 'Spacron Server' -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName 'Spacron Server' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${serverPort} -RemoteAddress '100.64.0.0/10' -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName 'SpacronServer' -ErrorAction Stop
  Start-Sleep -Seconds 4
  if (-not (Get-Process -Name 'spacron-server' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
    Write-Host 'The server did not start:'
    Get-Content (Join-Path $dir 'server.log') -Tail 20 -ErrorAction SilentlyContinue
    return
  }
  Write-Host "Done. Enter this address in Spacron: $ip"
}`;
}
