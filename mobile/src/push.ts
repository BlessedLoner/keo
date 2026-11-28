import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { RemoteClient } from './lib/remoteClient';

/**
 * Push notifications: Keo asks once for permission, makes Android's channels (one per kind, so the
 * user can tune each in Android's settings), gets this phone's Expo push token and gives it to Keo
 * Cloud through Keo Remote. Needs a real phone and a Keo app build with an Expo project id; without
 * one it quietly does nothing (the app still shows everything when opened).
 */

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

const CHANNELS: Array<[string, string, Notifications.AndroidImportance]> = [
  ['approvals', 'Approvals', Notifications.AndroidImportance.MAX],
  ['finished', 'Finished work', Notifications.AndroidImportance.DEFAULT],
  ['failed', 'Problems', Notifications.AndroidImportance.HIGH],
  ['answers', 'Answers from your PC', Notifications.AndroidImportance.DEFAULT],
  ['devices', 'New devices', Notifications.AndroidImportance.HIGH],
];

export async function setUpPush(client: RemoteClient): Promise<'on' | 'denied' | 'unavailable'> {
  if (!Device.isDevice) return 'unavailable';
  if (Platform.OS === 'android') {
    for (const [id, name, importance] of CHANNELS) await Notifications.setNotificationChannelAsync(id, { name, importance });
  }
  const now = await Notifications.getPermissionsAsync();
  const status = now.status === 'granted' ? now.status : (await Notifications.requestPermissionsAsync()).status;
  if (status !== 'granted') return 'denied';
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return 'unavailable';
  try {
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    return client.registerPush(token) ? 'on' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Where a tapped notification should take the user (keo://approval/…, keo://task/…). */
export function linkOf(r: Notifications.NotificationResponse | null | undefined): string | null {
  const link = r?.notification.request.content.data?.link;
  return typeof link === 'string' ? link : null;
}
