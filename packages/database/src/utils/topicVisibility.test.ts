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

  it("lets a topic's own visibility decide, otherwise checks its group, agent and session agents", () => {
    const built = new PgDialect().sqlToQuery(
      topicParentsVisibleTo({ userId: 'u1', workspaceId: 'ws1' })!,
    );

    expect(built.sql).toBe(
      '("topics"."visibility" IS NOT NULL OR (NOT EXISTS (SELECT 1 FROM "chat_groups" "pg_group" WHERE "pg_group"."id" = "topics"."group_id" AND "pg_group"."workspace_id" = $1 AND "pg_group"."visibility" = \'private\' AND "pg_group"."user_id" <> $2) AND NOT (EXISTS (SELECT 1 FROM "agents" "pa_agent" WHERE "pa_agent"."id" = "topics"."agent_id" AND "pa_agent"."workspace_id" = $3 AND "pa_agent"."visibility" = \'private\' AND "pa_agent"."user_id" <> $4) OR EXISTS (SELECT 1 FROM "chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."agent_id" = "topics"."agent_id" AND "vpg_link"."workspace_id" = $5 AND "vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id" = $6 AND "vpg_group"."visibility" = \'private\' AND "vpg_group"."user_id" <> $7)) AND NOT EXISTS (SELECT 1 FROM "agents_to_sessions" "ses_link" WHERE "topics"."agent_id" IS NULL AND "topics"."group_id" IS NULL AND "ses_link"."session_id" = "topics"."session_id" AND (EXISTS (SELECT 1 FROM "agents" "pa_agent" WHERE "pa_agent"."id" = "ses_link"."agent_id" AND "pa_agent"."workspace_id" = $8 AND "pa_agent"."visibility" = \'private\' AND "pa_agent"."user_id" <> $9) OR EXISTS (SELECT 1 FROM "chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."agent_id" = "ses_link"."agent_id" AND "vpg_link"."workspace_id" = $10 AND "vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id" = $11 AND "vpg_group"."visibility" = \'private\' AND "vpg_group"."user_id" <> $12)))))',
    );
    expect(built.params).toEqual([
      'ws1',
      'u1',
      'ws1',
      'u1',
      'ws1',
      'ws1',
      'u1',
      'ws1',
      'u1',
      'ws1',
      'ws1',
      'u1',
    ]);
  });
});
