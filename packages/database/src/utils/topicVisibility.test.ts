import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { messages } from '../schemas';
import {
  hasLiveParentTopic,
  isChannelTopicRef,
  searchableMessageTopicVisibility,
  searchableTopicVisibility,
  topicParentsVisibleTo,
} from './topicVisibility';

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

    // Sets independent of the topic row, so they are read once instead of once per topic.
    const hiddenGroups = `SELECT "pg_group"."id" FROM "chat_groups" "pg_group" WHERE "pg_group"."workspace_id" = $ AND "pg_group"."visibility" = 'private' AND "pg_group"."user_id" <> $`;
    const hiddenAgents = `SELECT "pa_agent"."id" FROM "agents" "pa_agent" WHERE "pa_agent"."workspace_id" = $ AND "pa_agent"."visibility" = 'private' AND "pa_agent"."user_id" <> $ UNION ALL SELECT "vpg_link"."agent_id" FROM "chat_groups_agents" "vpg_link" JOIN "agents" "vpg_agent" ON "vpg_agent"."id" = "vpg_link"."agent_id" JOIN "chat_groups" "vpg_group" ON "vpg_group"."id" = "vpg_link"."chat_group_id" WHERE "vpg_link"."workspace_id" = $ AND "vpg_agent"."virtual" = true AND "vpg_agent"."is_deleted" IS NOT TRUE AND "vpg_group"."workspace_id" = $ AND "vpg_group"."visibility" = 'private' AND "vpg_group"."user_id" <> $`;
    expect(built.sql.replaceAll(/\$\d+/g, '$')).toBe(
      `("topics"."visibility" IS NOT NULL OR (("topics"."group_id" IS NULL OR "topics"."group_id" NOT IN (${hiddenGroups})) AND ("topics"."agent_id" IS NULL OR "topics"."agent_id" NOT IN (${hiddenAgents})) AND ("topics"."agent_id" IS NOT NULL OR "topics"."group_id" IS NOT NULL OR "topics"."session_id" IS NULL OR "topics"."session_id" NOT IN (SELECT "ses_link"."session_id" FROM "agents_to_sessions" "ses_link" WHERE "ses_link"."agent_id" IN (${hiddenAgents})))))`,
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

describe('channel topic search visibility helpers', () => {
  it('keeps isChannelTopicRef free of joins, workspace_id, and agent_id for ParadeDB TopN scans', () => {
    const built = new PgDialect().sqlToQuery(isChannelTopicRef(messages.topicId));
    const lower = built.sql.toLowerCase();

    expect(lower).not.toContain(' join ');
    expect(lower).not.toContain('workspace_id');
    expect(lower).not.toContain('agent_id');
    expect(built.params).toEqual(['channel']);
  });

  it('includes readableChannelTopic only when callerAgentVisibility is not public', () => {
    const dialect = new PgDialect();
    const regular = dialect.sqlToQuery(
      searchableTopicVisibility({ userId: 'u1', workspaceId: 'ws1' })!,
    );
    const publicCaller = dialect.sqlToQuery(
      searchableTopicVisibility({
        callerAgentVisibility: 'public',
        userId: 'u1',
        workspaceId: 'ws1',
      })!,
    );

    expect(regular.sql).toContain('"channel_jobs" "rct_job"');
    expect(regular.sql).toContain('"channels" "rct_channel"');
    expect(regular.sql).toContain('"rct_channel"."is_deleted" IS NOT TRUE');
    expect(publicCaller.sql).not.toContain('"channel_jobs"');
    expect(publicCaller.sql.toLowerCase()).toContain('"topics"."sender_id" is null');
    expect(publicCaller.sql).toContain('"topics"."trigger" <>');
  });

  it('includes readableChannelTopicRef for messages only when callerAgentVisibility is not public', () => {
    const dialect = new PgDialect();
    const regular = dialect.sqlToQuery(
      searchableMessageTopicVisibility(messages.topicId, { userId: 'u1', workspaceId: 'ws1' })!,
    );
    const publicCaller = dialect.sqlToQuery(
      searchableMessageTopicVisibility(messages.topicId, {
        callerAgentVisibility: 'public',
        userId: 'u1',
        workspaceId: 'ws1',
      })!,
    );

    expect(regular.sql).toContain('"topics" "rct_topic"');
    expect(regular.sql).toContain('"channel_jobs" "rct_job"');
    expect(regular.sql).toContain('"channels" "rct_channel"');
    expect(publicCaller.sql).not.toContain('"channel_jobs"');
    expect(publicCaller.sql.toLowerCase()).toContain('"topics"."sender_id" is not null');
    expect(publicCaller.sql).toContain('"topics"."trigger" =');
  });
});
