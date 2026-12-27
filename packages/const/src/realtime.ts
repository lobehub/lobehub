/**
 * Topics of the per-user change feed. The server names one in `notifyUsers(topic, userIds)`; the
 * client hub routes the gateway's `user_changed { topic }` to views listening on it. Each name
 * must match the gateway's pattern: lowercase, starting with a letter, at most 32 characters.
 */
export const REALTIME_USER_TOPICS = {
  /** The user's briefs: one was created, read, resolved or deleted. */
  briefs: 'briefs',
  /** The inbox: a notification was delivered, read or archived. */
  notifications: 'notifications',
} as const;

export type RealtimeUserTopic = (typeof REALTIME_USER_TOPICS)[keyof typeof REALTIME_USER_TOPICS];
