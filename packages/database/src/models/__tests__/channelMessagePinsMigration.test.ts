// @vitest-environment node
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';

const migration = readMigrationFiles({
  migrationsFolder: path.join(__dirname, '../../../migrations'),
}).find((item) => item.sql.some((statement) => statement.includes('"channel_message_pins" (')));

if (!migration) throw new Error('channel_message_pins migration not found');

// Build the fully migrated database once; a cold PGlite database is slow to migrate.
const serverDB = await getTestDB();

describe('channel_message_pins migration', () => {
  it('replays on a database that already has it and keeps existing pins', async () => {
    const channelId = 'chn_pins_migration_replay';
    await serverDB.execute(
      sql`INSERT INTO channels (id, title) VALUES (${channelId}, 'pins replay')`,
    );
    const [message] = (
      await serverDB.execute<{ id: string }>(
        sql`INSERT INTO channel_messages (channel_id, sequence, content, request_key, routing_status)
            VALUES (${channelId}, 1, 'pinned', 'pins-replay', 'routed') RETURNING id`,
      )
    ).rows;
    await serverDB.execute(
      sql`INSERT INTO channel_message_pins (channel_id, message_id) VALUES (${channelId}, ${message.id})`,
    );

    for (let replay = 0; replay < 2; replay += 1) {
      for (const statement of migration.sql) await serverDB.execute(sql.raw(statement));
    }

    const pins = await serverDB.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM channel_message_pins WHERE channel_id = ${channelId}`,
    );
    expect(pins.rows[0].count).toBe(1);

    // The unique index and the message foreign key still hold after replay.
    await expect(
      serverDB.execute(
        sql`INSERT INTO channel_message_pins (channel_id, message_id) VALUES (${channelId}, ${message.id})`,
      ),
    ).rejects.toThrow();
    await serverDB.execute(sql`DELETE FROM channel_messages WHERE id = ${message.id}`);
    const afterDelete = await serverDB.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM channel_message_pins WHERE channel_id = ${channelId}`,
    );
    expect(afterDelete.rows[0].count).toBe(0);

    await serverDB.execute(sql`DELETE FROM channels WHERE id = ${channelId}`);
  });
});
