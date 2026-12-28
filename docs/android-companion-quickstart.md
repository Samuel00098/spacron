# Android companion quickstart

Use Spacron desktop and the Android companion on the same Wi-Fi network. Keep the computer awake and Spacron open. You need a camera to scan the code. Pairing requires no paid account. For a first test, use a desktop workspace with a disposable conversation and no private files.

## Install and pair

1. On Android, open the [official release](https://github.com/Samuel00098/spacron-releases/releases/latest) and download **spacron-mobile.apk** under **Assets**. Open the APK. If Android requires permission to install from that browser or file manager, grant it for installation and turn it off again afterward.
2. Launch **Spacron**, review **Before you start**, then tap **Agree and continue**. Notification permission is optional for pairing. To explore without pairing, choose **Try without a computer**.
3. On the desktop, open **Settings → Environments & access → Sharing & access**. The Android app may still call this **Settings → Phone**. You can also search desktop settings for **Allow phones to connect**.
4. Turn on **Allow phones to connect**. Wait for **Listening** and a port number. Under **Pair a phone**, enter a name, then click **Show pairing code**. Keep the QR code private. Anyone who scans it could gain access to your workspace.
5. On the phone, tap **Settings**, scroll down to **CONNECTION**, then tap **Connect a computer**. Allow camera access when prompted. If Android already asked during startup, the scanner may open directly. Scan the desktop code.
6. Under **CONNECTION**, check **Paired as** and wait for **Status** to show **online**. Check that the phone appears under **Authorized devices** in desktop **Environments & access**.

## Read a conversation

Tap **Chats**, then tap the filter at the top. Select **All chats**, **No project**, or a project name. Tap an existing conversation and check that its latest message matches the desktop. If the list is empty, clear the search and switch back to **All chats**.

<img src="android-companion-chats.png" alt="Connected Android Chats screen showing the All chats filter and a disposable No Project thread" width="260" />

For alerts, open **Settings → NOTIFICATIONS** on Android. Enable notifications and use **Send test notification**. On desktop, select **Alerts** beside the phone under **Authorized devices** to review alert types and quiet hours.

## Disconnect

On the phone, tap **Settings → CONNECTION → Unpair this phone** to clear its saved connection. On the desktop, open **Settings → Environments & access → Authorized devices** and click **Revoke** beside that phone. You can revoke access even if the phone is lost or offline. Revoke any separate remote server pairing as well.

## Troubleshooting

- **Android reports a conflicting package.** A build signed with a different key cannot be upgraded in place. Use a fresh test device or the original distribution channel. Uninstalling clears local app data.
- **No pairing code.** Check **Sharing & access** for a port conflict. If another desktop instance is already listening, use that instance.
- **The scanner rejects the code.** Generate a fresh code in **Pair a phone** and fit the entire square in the camera frame.
- **Stuck connecting.** Confirm both devices are on the same private network and can reach each other. Guest Wi-Fi often isolates devices. Compare the phone's **Address** with the desktop listener and port (default `47821`). If the address changed, revoke the old pairing and scan a new code.

## Verification

**v6.0.12 UI check, 2026-12-28.** The desktop and Android source still use the pairing, chat filter and disconnect labels above. The [desktop settings tests](../src/lib/components/shared/ConnectionsSettings.test.tsx) passed, including QR display and retrying after a port conflict. The v6.0.12 APK differs from the one below and has not been paired in this check.

On 2026-12-27, the [v6.0.10 release](https://github.com/Samuel00098/spacron-releases/releases/tag/v6.0.10) APK matched GitHub’s SHA-256 digest and installed as **1.0.14** on a fresh Android 17 x86_64 emulator. It paired with **Spacron 6.0.10 on Windows 11 Pro x64**. The app showed **Connected** and **online**, listed the desktop’s **No Project** thread, opened it, and returned to **Unpaired** after disconnecting. The desktop device list was empty after revocation.

The test used an isolated desktop profile, the desktop pairing API and a virtual camera with the emulator host address. The desktop settings labels were checked against the UI source. Physical cameras, LAN discovery, Tailscale, remote control, push delivery and sending an agent message remain untested. The [historical implementation plan](mobile-companion-app.md) is separate from this guide.
