// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { userConnectors, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { ConnectorModel } from '../connector';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'connector-toolsets-migrated-user';

const insertConnector = async (identifier: string, metadata: Record<string, unknown> | null) => {
  const [row] = await serverDB
    .insert(userConnectors)
    .values({
      identifier,
      mcpConnectionType: 'http',
      mcpServerUrl: `https://${identifier}.example.com/mcp`,
      metadata,
      name: identifier,
      sourceType: 'custom',
      status: 'connected',
      userId,
    })
    .returning();
  return row;
};

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('ConnectorModel.queryAvailableForAgent · migrated plugins', () => {
  it('flags connectors migrated from a custom or a legacy plugin, and only those', async () => {
    await insertConnector('migrated-custom', { migratedFromCustomPlugin: true });
    await insertConnector('migrated-legacy', { migratedFromLegacyPlugin: true });
    await insertConnector('not-migrated', { migratedFromCustomPlugin: false });

    const available = await new ConnectorModel(serverDB, userId).queryAvailableForAgent();
    const flags = Object.fromEntries(
      available.map((row) => [row.identifier, row.migratedFromCustomPlugin]),
    );

    expect(flags).toEqual({
      'migrated-custom': true,
      'migrated-legacy': true,
      'not-migrated': undefined,
    });
    expect(available.find((row) => row.identifier === 'not-migrated')).not.toHaveProperty(
      'migratedFromCustomPlugin',
    );
  });
});
