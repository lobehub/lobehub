// @vitest-environment node
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import journal from '../migrations/meta/_journal.json';

const migrationsFolder = path.join(__dirname, '../migrations');

describe('channel_credential_grants migration', () => {
  const client = new PGlite({ extensions: { vector } });
  const db = drizzle({ client });

  const insertGrant = (values: Record<string, unknown>) => {
    const row = {
      agent_id: 'agent-1',
      credential_id: 7,
      grantor_id: 'grantor',
      key: 'GITHUB_TOKEN',
      ...values,
    };
    const columns = Object.keys(row);
    return client.query(
      `INSERT INTO channel_credential_grants (${columns.join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
  };

  beforeAll(async () => {
    await migrate(db, { migrationsFolder });
    await client.exec(`
      INSERT INTO users (id) VALUES ('grantor'), ('requester');
      INSERT INTO agents (id, user_id) VALUES ('agent-1', 'grantor');
      INSERT INTO channels (id, title, sequence) VALUES ('channel-1', 'Grants', 1);
      INSERT INTO channel_messages (id, channel_id, sequence, content, request_key, routing_status)
        VALUES ('00000000-0000-0000-0000-000000000001', 'channel-1', 1, 'root', 'rk', 'skipped');
      INSERT INTO channel_threads (id, channel_id, root_message_id, root_sequence)
        VALUES ('thread-1', 'channel-1', '00000000-0000-0000-0000-000000000001', 1);
    `);
  }, 120_000);

  afterAll(async () => {
    await client.close();
  });

  it.each(['0244_channel_credential_grants', '0250_channel_credential_grants_live_scope_by_owner'])(
    'replays %s idempotently',
    async (tag) => {
      const entry = journal.entries.find((candidate) => candidate.tag === tag);
      const migration = readMigrationFiles({ migrationsFolder }).find(
        ({ folderMillis }) => folderMillis === entry?.when,
      );
      if (!migration) throw new Error(`Migration ${tag} not found`);
      for (let replay = 0; replay < 2; replay += 1) {
        await db.transaction(async (tx) => {
          for (const statement of migration.sql) await tx.execute(statement);
        });
      }
    },
  );

  it('enforces the scope shape', async () => {
    await expect(insertGrant({ channel_id: 'channel-1', scope: 'agent' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insertGrant({ channel_id: 'channel-1', scope: 'thread' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insertGrant({ scope: 'channel' })).rejects.toMatchObject({ code: '23514' });
    await expect(
      insertGrant({ channel_id: 'channel-1', expires_at: new Date(), scope: 'once' }),
    ).rejects.toMatchObject({ code: '23514' });
    // A thread that is not in that channel.
    await expect(
      insertGrant({ channel_id: 'channel-1', scope: 'thread', thread_id: 'thread-x' }),
    ).rejects.toMatchObject({ code: '23503' });

    await insertGrant({ scope: 'agent' });
    await insertGrant({ channel_id: 'channel-1', scope: 'thread', thread_id: 'thread-1' });
  });

  it('keeps one live grant per scope, except for once grants', async () => {
    const live = { channel_id: 'channel-1', scope: 'channel' };
    const { rows } = await insertGrant(live);
    await expect(insertGrant(live)).rejects.toMatchObject({ code: '23505' });
    await expect(insertGrant({ scope: 'agent' })).rejects.toMatchObject({ code: '23505' });

    await client.query('UPDATE channel_credential_grants SET revoked_at = now() WHERE id = $1', [
      (rows[0] as { id: string }).id,
    ]);
    await insertGrant(live);

    const once = { channel_id: 'channel-1', scope: 'once' };
    await insertGrant(once);
    await insertGrant(once);
  });

  it('keeps the grantor’s own allow apart from grants to others, per workspace', async () => {
    await client.exec(`
      INSERT INTO users (id) VALUES ('other-requester');
      INSERT INTO workspaces (id, name, slug, primary_owner_id)
        VALUES ('ws-1', 'One', 'ws-1', 'grantor'), ('ws-2', 'Two', 'ws-2', 'grantor');
    `);
    const own = { key: 'NPM_TOKEN', requester_id: 'grantor', scope: 'agent' };
    // The grantor's own allow in one workspace, then in another, and in the personal space.
    await insertGrant({ ...own, workspace_id: 'ws-1' });
    await insertGrant({ ...own, workspace_id: 'ws-2' });
    await insertGrant(own);
    // A grant of the same key to someone else is not their own allow.
    const toOther = { ...own, requester_id: 'requester', workspace_id: 'ws-1' };
    await insertGrant(toOther);

    // Still one live own allow per workspace, and one live grant to others per scope.
    await expect(insertGrant({ ...own, workspace_id: 'ws-1' })).rejects.toMatchObject({
      code: '23505',
    });
    await expect(insertGrant(own)).rejects.toMatchObject({ code: '23505' });
    await expect(
      insertGrant({ ...toOther, requester_id: 'other-requester' }),
    ).rejects.toMatchObject({ code: '23505' });

    // Deleting a requester clears it on their grants without making two live ones clash.
    await insertGrant({ ...toOther, requester_id: 'other-requester', workspace_id: 'ws-2' });
    await client.query("DELETE FROM users WHERE id = 'other-requester'");
    const { rows } = await client.query(
      "SELECT requester_id FROM channel_credential_grants WHERE key = 'NPM_TOKEN' AND workspace_id = 'ws-2' AND requester_id IS DISTINCT FROM grantor_id",
    );
    expect(rows).toEqual([{ requester_id: null }]);
  });

  it('goes away with the thread it covers', async () => {
    await client.query("DELETE FROM channel_threads WHERE id = 'thread-1'");
    const { rows } = await client.query(
      "SELECT 1 FROM channel_credential_grants WHERE thread_id = 'thread-1'",
    );
    expect(rows).toHaveLength(0);
  });
});
