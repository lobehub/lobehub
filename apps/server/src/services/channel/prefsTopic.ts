/**
 * The user-feed topic (`notifyUsers`) for a user's own Channel list settings: read marks, pins,
 * sections, hidden conversations and notification mute. Clients read their list and sections
 * again when it arrives. Must match the client's subscription and the gateway's topic pattern
 * (`^[a-z][a-z0-9_]{0,31}$`).
 */
export const CHANNEL_PREFS_TOPIC = 'channel_prefs';
