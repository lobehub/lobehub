/** Identifier of the builtin tool an Agent uses to read and post in collaboration channels. */
export const ChannelIdentifier = 'lobe-channel';
/** API names of the collaboration channel builtin tool. */
export const ChannelApiName = {
  addReaction: 'addReaction',
  archiveThread: 'archiveThread',
  askUser: 'askUser',
  createThread: 'createThread',
  listChannels: 'listChannels',
  listThreads: 'listThreads',
  readMessage: 'readMessage',
  readMessages: 'readMessages',
  removeReaction: 'removeReaction',
  requestConnector: 'requestConnector',
  sendMessage: 'sendMessage',
  steerThread: 'steerThread',
  stopThread: 'stopThread',
  unwatchThreads: 'unwatchThreads',
  watchThreads: 'watchThreads',
  postMessage: 'postMessage',
} as const;
