// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConnectorModel } from '@/database/models/connector';
import { userConnectors, userConnectorTools, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { getConnectorToolPermission } from '@/libs/mcp/connectorPermissionCheck';

import { upsertConnectorEntry } from './upsertConnectorEntry';

const userId = 'renamed-builtin-user';

let serverDB: LobeChatDatabase;
let legacyRowId: string;

const permission = (identifier: string) =>
  getConnectorToolPermission(serverDB, userId, identifier, 'generateVideo');

beforeEach(async () => {
  serverDB = await getTestDB();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  const [row] = await serverDB
    .insert(userConnectors)
    .values({
      identifier: 'lobe-video-generation',
      name: 'Video Generation',
      sourceType: 'builtin',
      status: 'connected',
      userId,
    })
    .returning();
  legacyRowId = row.id;
  await serverDB.insert(userConnectorTools).values({
    crudType: 'create',
    permission: 'disabled',
    toolName: 'generateVideo',
    userConnectorId: legacyRowId,
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('a builtin tool disabled before it was renamed', () => {
  it.each(['builtin-video-generation', 'lobe-video-generation'])(
    'stays disabled when called as %s',
    async (identifier) => {
      expect(await permission(identifier)).toBe('disabled');
    },
  );

  it('keeps its row when the settings panel syncs the renamed tool', async () => {
    const result = await upsertConnectorEntry(
      { connectorModel: new ConnectorModel(serverDB, userId), serverDB, userId },
      { identifier: 'builtin-video-generation', name: 'Video Generation', sourceType: 'builtin' },
    );

    expect(result).toEqual({ connectorId: legacyRowId, writable: true });
    const rows = await serverDB
      .select({ id: userConnectors.id })
      .from(userConnectors)
      .where(eq(userConnectors.userId, userId));
    expect(rows).toEqual([{ id: legacyRowId }]);
    expect(await permission('builtin-video-generation')).toBe('disabled');
  });

  it('does not affect other tools', async () => {
    expect(await permission('builtin-calculator')).toBeNull();
  });
});
