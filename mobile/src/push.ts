import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Camera } from 'expo-camera';

/** Asks for notification and camera access once, at first launch. Never throws. */
export async function requestStartupPermissions(): Promise<void> {
  try { if (!(await Notifications.getPermissionsAsync()).granted) await Notifications.requestPermissionsAsync(); } catch {}
  try { if (!(await Camera.getCameraPermissionsAsync()).granted) await Camera.requestCameraPermissionsAsync(); } catch {}
}

/** Returns this phone's Expo push token, requesting permission only when asked. */
export async function getPushToken(requestPermission = false): Promise<string | null> {
  try {
    if (Constants.platform?.android) {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Agent activity',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    const cur = await Notifications.getPermissionsAsync();
    const perm = cur.granted || !requestPermission ? cur : await Notifications.requestPermissionsAsync();
    if (!perm.granted) return null;
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
    return (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data;
  } catch {
    return null;
  }
}
