import { channelActions } from '@/store/channel';

/**
 * Opens the caller's direct conversation with an Agent and sends `content` there. Resolves to the
 * conversation's id, or `undefined` when no direct conversation can be opened.
 */
export const openDirectAndSend = async (
  agentId: string,
  content: string,
): Promise<string | undefined> => {
  const channelId = await channelActions.openDirect(agentId);
  if (!channelId) return undefined;

  await channelActions.send({ channelId, content, mentions: [], requestKey: crypto.randomUUID() });
  return channelId;
};
