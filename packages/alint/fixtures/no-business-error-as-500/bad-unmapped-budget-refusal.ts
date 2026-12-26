// Fixture: a user-triggered summary calls the reader's own mini model. When the
// reader has no credits the runtime throws `{ errorType: 'InsufficientBudgetForModel' }`,
// a plain object, and tRPC answers an empty-message 500
// (production logs 2026-12-11: channel.createAwayDigest, 17 × 500 in one hour).
import { type LobeChatDatabase } from '@lobechat/database';

import { DEFAULT_MINI_MODEL, DEFAULT_MINI_PROVIDER } from '@/const/settings';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { AWAY_DIGEST_SCHEMA, buildAwayDigestPrompt, type MissedChannel } from './prompt';

/**
 * What the caller missed across several Channels, written when the reader opens
 * the app (`channel.createAwayDigest`) and paid from the reader's own quota.
 */
export const writeAwayDigest = async (
  db: LobeChatDatabase,
  {
    channels,
    userId,
    workspaceId,
  }: { channels: MissedChannel[]; userId: string; workspaceId?: string },
) => {
  const runtime = await initModelRuntimeFromDB(db, userId, DEFAULT_MINI_PROVIDER, workspaceId);
  const prompt = buildAwayDigestPrompt(channels);

  // alint-expect
  const result = await runtime.generateObject(
    { messages: prompt.messages, model: DEFAULT_MINI_MODEL, schema: AWAY_DIGEST_SCHEMA },
    { metadata: { trigger: 'channel' } },
  );

  return { content: result, createdAt: new Date() };
};
