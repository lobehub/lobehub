import type { HeteroSessionImportPayload, HeteroSessionImportResult } from '@lobechat/types';
import { and, eq, isNull, like, not, or, type SQL, sql } from 'drizzle-orm';

import { messages, topics } from '../../schemas';
import type { Transaction } from '../../type';

/** How a sync that nobody watches treats what it finds. */
export interface AutomaticImportOptions {
  /** the caller already uploaded this session, so its topic has to be there */
  continues?: boolean;
}

const importedMessage = or(
  like(messages.clientId, 'claude-code-%'),
  like(messages.clientId, 'codex-%'),
)!;

/**
 * Why an automatic import must leave this session alone. A person who imports by hand
 * sees what they get; a background sync would quietly
 * - put a conversation in LobeHub a second time, when a LobeHub run made the session or
 *   it was imported in another space (`linked`)
 * - mix the terminal's messages into one that went on in LobeHub (`continued`)
 * - bring back the rest of a topic that was deleted for good (`trashed`)
 */
export const findAutomaticImportSkip = async (
  tx: Transaction,
  {
    existingTopicId,
    messageScope,
    options,
    session,
    userId,
  }: {
    existingTopicId?: string;
    messageScope?: SQL;
    options: AutomaticImportOptions;
    session: HeteroSessionImportPayload;
    userId: string;
  },
): Promise<Pick<HeteroSessionImportResult, 'skippedReason' | 'topicId'> | undefined> => {
  if (existingTopicId) {
    const [own] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.topicId, existingTopicId),
          messageScope,
          or(isNull(messages.clientId), not(importedMessage)),
        ),
      )
      .limit(1);
    return own && { skippedReason: 'continued', topicId: existingTopicId };
  }

  const [other] = await tx
    .select({ id: topics.id })
    .from(topics)
    .where(
      and(
        eq(topics.userId, userId),
        or(
          eq(topics.clientId, session.topicClientId),
          eq(sql`${topics.metadata}->>'heteroSessionId'`, session.sessionId),
        ),
      ),
    )
    .limit(1);
  if (other) return { skippedReason: 'linked', topicId: other.id };

  return options.continues ? { skippedReason: 'trashed', topicId: '' } : undefined;
};
