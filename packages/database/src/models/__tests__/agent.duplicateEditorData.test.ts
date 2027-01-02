// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'duplicate-editor-data-test-user-id';
const agentModel = new AgentModel(serverDB, userId);

const editorData = { root: { children: [{ type: 'paragraph' }], type: 'root' } };

const duplicateOf = async (overrides?: { editorData: null; systemRole: string }) => {
  const [source] = await serverDB
    .insert(agents)
    .values({ editorData, systemRole: 'source prompt', userId })
    .returning();
  const result = await agentModel.duplicate(source.id, undefined, overrides);
  return serverDB.query.agents.findFirst({ where: eq(agents.id, result!.agentId) });
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel.duplicate editorData', () => {
  it('copies the editor document along with the system role', async () => {
    const copy = await duplicateOf();

    expect(copy?.editorData).toEqual(editorData);
    expect(copy?.systemRole).toBe('source prompt');
  });

  it('lets an override clear the source editor document', async () => {
    const copy = await duplicateOf({ editorData: null, systemRole: 'platform prompt' });

    expect(copy?.editorData).toBeNull();
    expect(copy?.systemRole).toBe('platform prompt');
  });
});
