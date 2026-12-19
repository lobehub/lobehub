// @vitest-environment node
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { eq } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import journal from '../migrations/meta/_journal.json';
import { channelJobs } from '../src/schemas';

const migrationsFolder = path.join(__dirname, '../migrations');

const CHANNEL = 'channel-1';
const MESSAGE = '00000000-0000-0000-0000-000000000001';
const REQUESTER = '00000000-0000-0000-0000-0000000000a1';
const AGENT_MEMBER = '00000000-0000-0000-0000-0000000000a2';

describe('channel_jobs.blocked_topic_id migration', () => {
  const client = new PGlite({ extensions: { vector } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder });
    await client.exec(`
      INSERT INTO users (id) VALUES ('owner');
      INSERT INTO agents (id, user_id) VALUES ('agent-1', 'owner');
      INSERT INTO topics (id, user_id, title) VALUES ('topic-held', 'owner', 'Running elsewhere');
      INSERT INTO channels (id, title, sequence) VALUES ('${CHANNEL}', 'Blocked topic', 1);
      INSERT INTO channel_members (id, channel_id, actor_type, user_id, role)
        VALUES ('${REQUESTER}', '${CHANNEL}', 'user', 'owner', 'owner');
      INSERT INTO channel_members (id, channel_id, actor_type, agent_id, name, config)
        VALUES ('${AGENT_MEMBER}', '${CHANNEL}', 'agent', 'agent-1', 'Agent', '{}');
      INSERT INTO channel_messages (id, channel_id, sequence, content, request_key, routing_status)
        VALUES ('${MESSAGE}', '${CHANNEL}', 1, 'hi', 'rk', 'skipped');
    `);
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  it('replays idempotently', async () => {
    const entry = journal.entries.find(({ tag }) => tag === '0250_channel_jobs_blocked_topic');
    const migration = readMigrationFiles({ migrationsFolder }).find(
      ({ folderMillis }) => folderMillis === entry?.when,
    );
    if (!migration) throw new Error('Blocked topic migration not found');
    for (let replay = 0; replay < 2; replay += 1) {
      await db.transaction(async (tx) => {
        for (const statement of migration.sql) await tx.execute(statement);
      });
    }
  });

  it('stores the topic a queued job waits on, apart from its own topic', async () => {
    const [job] = await db
      .insert(channelJobs)
      .values({
        blockedCode: 'topic_busy',
        blockedTopicId: 'topic-held',
        channelId: CHANNEL,
        memberId: AGENT_MEMBER,
        messageId: MESSAGE,
        requesterMemberId: REQUESTER,
      })
      .returning();
    expect(job).toMatchObject({ blockedTopicId: 'topic-held', status: 'queued', topicId: null });

    await expect(
      db
        .update(channelJobs)
        .set({ blockedTopicId: 'topic-missing' })
        .where(eq(channelJobs.id, job.id)),
    ).rejects.toMatchObject({ cause: { code: '23503' } });
  });

  it('forgets a topic that is deleted', async () => {
    await client.query("DELETE FROM topics WHERE id = 'topic-held'");
    const [job] = await db.select().from(channelJobs).where(eq(channelJobs.messageId, MESSAGE));
    expect(job).toMatchObject({ blockedCode: 'topic_busy', blockedTopicId: null });
  });
});
