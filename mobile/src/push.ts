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
  try { if (!(await Notifications.getPermissionsAsync()).granted) await Notifications.requestPermissionsAsync(); } catch {}
  try { if (!(await Camera.getCameraPermissionsAsync()).granted) await Camera.requestCameraPermissionsAsync(); } catch {}
}

/** Checks notification permission on this phone, requesting it only when asked. */
export async function ensureNotificationPermission(requestPermission = false): Promise<boolean> {
  try {
    await ensureNotificationChannel();
    const cur = await Notifications.getPermissionsAsync();
    if (cur.granted) return true;
    if (!requestPermission) return false;
    return (await Notifications.requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Returns this phone's Expo push token when EAS/FCM is configured, otherwise null. */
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

/** Displays a local notification immediately on the phone. */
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
