import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { messages } from '../schemas';
import { hasLiveParentTopic, topicParentsVisibleTo } from './topicVisibility';

describe('hasLiveParentTopic', () => {
  it('keeps topic-less rows and requires a live parent for topic-backed rows', () => {
    const built = new PgDialect().sqlToQuery(hasLiveParentTopic(messages.topicId));

    expect(built.sql).toBe(
      '("messages"."topic_id" IS NULL OR EXISTS (SELECT 1 FROM "topics" WHERE "topics"."id" = "messages"."topic_id" AND "topics"."is_deleted" IS NOT TRUE))',
    );
  });
});

describe('topicParentsVisibleTo', () => {
  it('is a no-op in personal scope', () => {
    expect(topicParentsVisibleTo({ userId: 'u1' })).toBeUndefined();
    expect(topicParentsVisibleTo({ userId: 'u1', workspaceId: ' ' })).toBeUndefined();
  });

  it("lets a topic's own visibility decide, otherwise hides others' private agents and groups", () => {
    const built = new PgDialect().sqlToQuery(
      topicParentsVisibleTo({ userId: 'u1', workspaceId: 'ws1' })!,
    );

    expect(built.sql).toBe(
      '("topics"."visibility" IS NOT NULL OR (NOT EXISTS (SELECT 1 FROM "agents" WHERE "agents"."id" = "topics"."agent_id" AND "agents"."workspace_id" = $1 AND "agents"."visibility" = \'private\' AND "agents"."user_id" <> $2) AND NOT EXISTS (SELECT 1 FROM "chat_groups" WHERE "chat_groups"."id" = "topics"."group_id" AND "chat_groups"."workspace_id" = $3 AND "chat_groups"."visibility" = \'private\' AND "chat_groups"."user_id" <> $4)))',
    );
    expect(built.params).toEqual(['ws1', 'u1', 'ws1', 'u1']);
  });
});
