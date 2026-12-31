/**
 * The `lobe-channel` APIs a Task run gets. It reads the group Channels both the person it runs for
 * and its Agent are members of, and never posts, reacts or asks there.
 */
export const TASK_CHANNEL_READ_APIS = [
  'listChannels',
  'listThreads',
  'readMessage',
  'readMessages',
] as const;
