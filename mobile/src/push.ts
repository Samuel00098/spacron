import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Camera } from 'expo-camera';

const ALERT_CHANNEL_ID = 'agent-alerts';

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
} catch {
  // Non-native / test runtime.
}

let channelReady = false;

function isNotificationGranted(perms: Notifications.NotificationPermissionsStatus): boolean {
  if (perms.granted) return true;
  if (Platform.OS === 'ios') {
    const iosStatus = perms.ios?.status;
    return iosStatus === Notifications.IosAuthorizationStatus.AUTHORIZED
      || iosStatus === Notifications.IosAuthorizationStatus.PROVISIONAL
      || iosStatus === Notifications.IosAuthorizationStatus.EPHEMERAL;
  }
  return false;
}

const REQUEST_OPTIONS: Notifications.NotificationPermissionsRequest = {
  ios: {
    allowAlert: true,
    allowBadge: false,
    allowSound: true,
  },
};

/** Creates the Android high-importance notification channel so alerts pop up with sound. */
export async function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android' || channelReady) return;
  try {
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL_ID, {
      name: 'Agent activity',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 200, 120, 200],
    });
    channelReady = true;
  } catch {}
}

/** Asks for notification and camera access once, at first launch. Never throws. */
export async function requestStartupPermissions(): Promise<void> {
  await ensureNotificationChannel();
  try {
    const cur = await Notifications.getPermissionsAsync();
    if (!isNotificationGranted(cur)) await Notifications.requestPermissionsAsync(REQUEST_OPTIONS);
  } catch {}
  try { if (!(await Camera.getCameraPermissionsAsync()).granted) await Camera.requestCameraPermissionsAsync(); } catch {}
}

/** Checks notification permission on this phone, requesting it only when asked. */
export async function ensureNotificationPermission(requestPermission = false): Promise<boolean> {
  try {
    await ensureNotificationChannel();
    const cur = await Notifications.getPermissionsAsync();
    if (isNotificationGranted(cur)) return true;
    if (!requestPermission) return false;
    return isNotificationGranted(await Notifications.requestPermissionsAsync(REQUEST_OPTIONS));
  } catch {
    return false;
  }
}

/** Returns this phone's Expo push token when EAS/APNs/FCM is configured, otherwise null. */
export async function getPushToken(requestPermission = false): Promise<string | null> {
  try {
    if (!(await ensureNotificationPermission(requestPermission))) return null;
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
    if (!projectId) return null;
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch {
    return null;
  }
}

/** Removes this app's delivered notifications, which also clears the count on its icon. */
export async function clearNotifications(): Promise<void> {
  try { await Notifications.dismissAllNotificationsAsync(); } catch {}
  try { await Notifications.setBadgeCountAsync(0); } catch {}
}

/** Displays a local notification immediately on iOS and Android. */
export async function showLocalNotification(title: string, body: string): Promise<boolean> {
  try {
    if (!(await ensureNotificationPermission(false))) return false;
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: 'default' },
      trigger: Platform.OS === 'android' ? { channelId: ALERT_CHANNEL_ID } : null,
    });
    return true;
  } catch {
    return false;
  }
}
