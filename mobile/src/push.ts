import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';

/** Asks permission and returns this phone's Expo push token, or null. */
export async function getPushToken(): Promise<string | null> {
  try {
    const cur = await Notifications.getPermissionsAsync();
    const perm = cur.granted ? cur : await Notifications.requestPermissionsAsync();
    if (!perm.granted) return null;
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
    return (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data;
  } catch {
    return null;
  }
}
