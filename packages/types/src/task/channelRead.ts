/**
 * The `lobe-channel` APIs a Task run gets. It reads the group Channels both the person it runs for
 * and its Agent are members of; the tool never posts, reacts or asks there. Posting goes through
 * `lh channel post`, as for any run outside a Channel.
 */
export const TASK_CHANNEL_READ_APIS = [
  'listChannels',
  'listThreads',
  'readMessage',
  'readMessages',
] as const;
