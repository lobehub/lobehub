/**
 * Default Android notification channel id. Must match the channel the mobile
 * client creates via `Notifications.setNotificationChannelAsync`; otherwise
 * Android silently drops the notification.
 */
export const DEFAULT_PUSH_CHANNEL_ID = 'default';

/** APNs topic of the Lobot iOS app: its bundle id. */
export const LOBOT_APNS_TOPIC = 'com.lobehub.lobot';

/** APNs topic of Lobot's VoIP pushes. Only an incoming call may go out on it. */
export const LOBOT_VOIP_APNS_TOPIC = `${LOBOT_APNS_TOPIC}.voip`;
