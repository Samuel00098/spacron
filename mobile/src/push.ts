import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';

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
