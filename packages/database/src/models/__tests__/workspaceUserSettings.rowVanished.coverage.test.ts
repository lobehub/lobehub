// @vitest-environment node
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users, workspaces, workspaceUserSettings } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { WorkspaceUserSettingsModel } from '../workspaceUserSettings';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'wus-vanish-cov-user';
const workspaceId = 'wus-vanish-cov-ws';

const settingsRow = and(
  eq(workspaceUserSettings.workspaceId, workspaceId),
  eq(workspaceUserSettings.userId, userId),
);

/**
 * Wait until another backend is blocked on a lock held by `holderPid`. Polled from a separate
 * connection: inside the holder's transaction `pg_stat_activity` would stay a cached snapshot.
 */
const waitUntilBlockedBy = async (holderPid: number) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await serverDB.execute<{ waiting: number }>(
      sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${holderPid} = ANY(pg_blocking_pids(pid))`,
    );
    if (Number(rows[0]?.waiting) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the preference write never blocked on the settings row lock');
};

const cleanup = async () => {
  // The workspace and the settings row cascade from the user.
  await serverDB.delete(users).where(inArray(users.id, [userId]));
};

// Holding a row lock on one backend while the model writes through another needs a real
// multi-connection Postgres pool. The default client-db PGlite engine serves a single
// connection, so the write cannot progress past the holder's transaction. Run these against
// node-postgres (`TEST_SERVER_DB=1`).
describe.skipIf(process.env.TEST_SERVER_DB !== '1')(
  'WorkspaceUserSettingsModel preference writes',
  () => {
    beforeEach(async () => {
      await cleanup();
      await serverDB.insert(users).values({ id: userId });
      await serverDB
        .insert(workspaces)
        .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: workspaceId });
    });

    afterEach(cleanup);

    it('starts from empty preferences and recreates the row when it is deleted while the write waits for it', async () => {
      const model = new WorkspaceUserSettingsModel(serverDB, userId, workspaceId);
      await model.updatePreference({ sidebarPinnedItemIds: ['old-pin'], worktreeModeDirs: ['/a'] });

      let write!: Promise<unknown>;
      await serverDB.transaction(async (tx) => {
        const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        // Hold the row so the write finds it present, then waits on its lock.
        await tx.select().from(workspaceUserSettings).where(settingsRow).for('update');
        write = model.updatePreference({ sidebarPinnedItemIds: ['new-pin'] });
        // Keep a rejection from surfacing as unhandled before it is awaited below.
        write.catch(() => {});
        await waitUntilBlockedBy(Number(rows[0].pid));
        // The row goes away (e.g. an orphan sweep) before the write can read it.
        await tx.delete(workspaceUserSettings).where(settingsRow);
      });

      await expect(write).resolves.toEqual({ preference: { sidebarPinnedItemIds: ['new-pin'] } });

      // The write recreated the row from empty preferences: nothing of the deleted row survives.
      const rows = await serverDB.select().from(workspaceUserSettings).where(settingsRow);
      expect(rows).toHaveLength(1);
      expect(rows[0].preference).toEqual({ sidebarPinnedItemIds: ['new-pin'] });
    });
  },
);
