# Android companion quickstart

The Spacron Android companion pairs with your desktop Spacron workspace over your local network (or Tailscale) so you can follow agent conversations, answer prompts, view Agent Arena runs, and receive completion alerts from your phone.

> **Looking for the original design doc?** The historical implementation plan remains untouched at [docs/mobile-companion-app.md](mobile-companion-app.md). This page is the end-user setup guide for the current app.

## Prerequisites

- **Spacron desktop** installed and running on Windows, macOS, or Linux (Phone link runs inside the desktop Electron app; it is not available in a browser-only dev preview).
- **Android phone or tablet** with a camera (to scan the pairing QR code) and permission to install APKs from your browser or file manager.
- **Shared network:** Your phone and computer must be on the same Wi-Fi/LAN, or connected to the same Tailscale tailnet.
- **No Spacron account required:** Pairing uses a one-time QR code with a per-device token and a pinned self-signed TLS certificate (`SHA-256` fingerprint).

## 1. Install the Android companion APK

1. Open the [latest Spacron release](https://github.com/Samuel00098/spacron-releases/releases/latest) on your Android device (or transfer the file from your computer).
2. Download `spacron-mobile.apk` from the release assets.
3. Open the downloaded APK and approve **Install unknown apps** if Android prompts you.
4. Launch **Spacron** on your phone. On first run, read **Before you start** and tap **Agree and continue**.

*(Optional: Before pairing with a computer, you can tap **Try without a computer** under **Settings → CONNECTION** to explore the built-in sample workspace.)*

## 2. Pair with Spacron desktop

### On your computer

1. Open **Settings** (`Ctrl+,` on Windows/Linux or `Cmd+,` on macOS) and select **Phone** (under **Connections**).
2. Turn on **Allow phones to connect**. Spacron starts an encrypted listener (default TCP port `47821`) and displays the reachable host addresses under **Status**.
3. Under **Pair a phone**, enter a **Phone name** (for example `My phone`) and click **Show pairing code**.

Treat the QR code like a password — it carries a one-time device token for that phone only. If you have an active remote workspace configured, Spacron also pairs the phone with your remote server so it can still read chats while your laptop is off. To message, stop and approve agents on the server too, turn on control for that phone under **Settings → Phone → Remote server phones** (Tailscale or an encrypted connection only).

### On your Android device

1. Open the **Settings** tab at the bottom of the app.
2. Under **CONNECTION**, tap **Connect a computer**.
3. Tap **Allow camera** if prompted, then scan the QR code displayed on your computer.
4. Once scanned, the **CONNECTION** card shows **Paired as**, **Status**, **Address**, and the pinned **Certificate** fingerprint, and the status badge in the top-right header switches to online.

## 3. Open a conversation and manage alerts

- **Open an existing conversation:** Tap the **Chats** tab. Use the section picker at the top to switch between **Standalone chats**, **All projects**, and **Agent Arena**. Tap any thread to read streamed replies, view changed files, answer agent questions, or send a follow-up message.
- **Start a new chat:** While connected (`online`), tap **+** in the **Chats** header (or pick a project under **All projects**).
- **Other tabs:** Use **Bots** for scheduled/outside-project bots, **Tasks** for project tasks and files, **Auto** for automation runs, and **Usage** for provider usage summaries.
- **Configure alerts:**
  - On the phone, open **Settings → NOTIFICATIONS** to enable **Push notifications**, toggle **Finished**, **Needs input**, and **Failed** alerts, or tap **Send test notification**.
  - On the desktop, open **Settings → Phone → Paired phones** to toggle per-device alert types or configure **Quiet hours**.

## 4. Unpair or revoke a phone

- **From the phone:** Open **Settings → CONNECTION** and tap **Unpair this phone**. This stops background alerts and clears the saved pairing credentials from the device.
- **From the desktop (recommended if the phone is offline or lost):** Open **Settings → Phone → Paired phones** and click **Revoke** next to the phone. If the phone was also paired with a remote server, revoke it under **Remote server phones** as well.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| Status stays **connecting** or **offline** after pairing | Phone and desktop cannot reach each other over the network | Confirm both devices are on the same Wi-Fi (guest Wi-Fi with client isolation blocks device-to-device traffic) or both are connected to Tailscale. Verify **Settings → Phone** on desktop says **Listening on port 47821** and shows the IP address listed on the phone. |
| Connection times out on Windows/Linux/macOS LAN | Local firewall blocking inbound TCP port `47821` | Allow Spacron through the OS firewall on private networks for TCP port `47821`. |
| Phone went offline after changing Wi-Fi networks | Desktop LAN IP changed and is no longer in the scanned host list | Unpair on the phone (or **Revoke** on desktop) and scan a fresh QR code from **Settings → Phone**, or pair while Tailscale is active so the Tailscale IP stays stable. |
| Scanner says *"That is not a Spacron pairing code."* | Wrong QR code or incomplete scan | Make sure you are scanning the QR code generated by **Settings → Phone → Show pairing code** and that the full code is visible and sharp. |
| Status shows **Online via server (messages queue)** | Desktop app is closed or computer is asleep, and remote server fallback is active | Wake the computer and open Spacron desktop, or turn on control for this phone under **Remote server phones** so messages go straight to the server's agents. |
| Desktop shows *alerts not set up on the phone yet* or alerts never arrive | Android notification permission denied or Push notifications disabled | In the phone app, open **Settings → NOTIFICATIONS**, enable **Push notifications**, tap **Allow notifications** or **Phone app settings** to grant Android notification permission, then use **Send test notification**. |
| Desktop says *Phone link is only available in the desktop app.* | Viewing Spacron in a web browser instead of the desktop Electron build | Launch the installed Spacron desktop app (or `npm run dev:electron`). |

## Verification status

- **Inspected versions:** Desktop `v5.3.21` (`src/lib/components/shared/PhoneLinkSettings.tsx`, `src/lib/components/shared/SettingsModal.tsx`, `electron/phoneLink/PhoneLinkServer.ts`) and Android companion `1.0.7` (`mobile/App.tsx`, `mobile/src/pairing.ts`, `mobile/app.json`, release asset `spacron-mobile.apk` in `v5.3.21`).
- **Verified locally (automated tests & source audit):** Pairing payload parsing, TLS fingerprint pinning, WebSocket gateway client, and Phone Link server unit tests (`electron/phoneLink/PhoneLinkServer.test.ts`, `src/lib/services/phone-link.test.ts`, `mobile/src/client.test.ts`).
- **Not yet verified on hardware:** Sideloading `spacron-mobile.apk` onto a physical Android device and completing a live QR pairing, live conversation round-trip, and live unpair/revoke flow. Unsupported/untested paths: iOS builds are not currently published in the GitHub release assets (`spacron-mobile.apk` is Android-only).
