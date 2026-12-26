import type { ChannelExecutionBinding } from '@lobechat/types';
import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';

import { revoked, type Scope } from './scope';

const binding = z.object({
  kind: z.enum(['connected', 'sponsored']),
  requesterId: z.string().min(1),
  executionUserId: z.string().min(1),
  version: z.literal(1),
});

// A private Channel execution is allowed to read exactly its reserved sender
// topic. Never treat it as a share grant or remove the sender from that topic.
export function channelBinding(scope: Scope, value: unknown) {
  if (value === undefined) return;
  const result = binding.safeParse(value);
  if (
    !result.success ||
    result.data.executionUserId !== scope.userId ||
    (result.data.kind === 'connected' ? !!scope.workspaceId : !scope.workspaceId)
  )
    revoked();
  return result.data;
}

export function senderScope(
  db: LobeChatDatabase,
  scope: Scope,
  visitor?: string,
  reserved?: ChannelExecutionBinding,
) {
  const channel = channelBinding(scope, reserved);
  if (!channel) return visitor ? eq(topics.senderId, visitor) : isNull(topics.senderId);
  if (visitor) revoked();
  return and(
    eq(topics.trigger, CHANNEL_TOPIC_TRIGGER),
    eq(topics.userId, scope.userId),
    eq(topics.senderId, channel.requesterId),
    exists(
      db
        .select({ one: sql`1` })
        .from(users)
        .where(eq(users.id, channel.requesterId)),
    ),
  );
}
