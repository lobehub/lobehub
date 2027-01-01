// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentDocumentModel } from '../agentDocument';

const userId = 'read-access-user';
const otherUserId = 'read-access-other-user';
const agentId = 'read-access-agent';

const serverDB: LobeChatDatabase = await getTestDB();
let model: AgentDocumentModel;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agents).values([{ id: agentId, userId }]);
  model = new AgentDocumentModel(serverDB, userId);
});

describe('AgentDocumentModel.findReadAccess', () => {
  it('reports readable access by document id and by binding id', async () => {
    const doc = await model.create(agentId, 'rules.md', 'rules');

    expect(await model.findReadAccess(agentId, doc.documentId)).toBe(true);
    expect(await model.findReadAccess(agentId, doc.id)).toBe(true);
  });

  it('reports false when the binding cannot be read', async () => {
    const doc = await model.create(agentId, 'locked.md', 'locked');
    await serverDB
      .update(agentDocuments)
      .set({ accessSelf: 0 })
      .where(eq(agentDocuments.id, doc.id));

    expect(await model.findReadAccess(agentId, doc.documentId)).toBe(false);
    expect(await model.findReadAccess(agentId, doc.id)).toBe(false);
  });

  it('reports undefined when the agent holds no binding', async () => {
    const doc = await model.create(agentId, 'gone.md', 'gone');

    expect(await model.findReadAccess(agentId, 'docs_missing')).toBeUndefined();
    expect(await model.findReadAccess(agentId, '00000000-0000-4000-8000-000000000000')).toBeUndefined();

    const otherModel = new AgentDocumentModel(serverDB, otherUserId);
    expect(await otherModel.findReadAccess(agentId, doc.documentId)).toBeUndefined();

    await model.delete(doc.id);
    expect(await model.findReadAccess(agentId, doc.documentId)).toBeUndefined();
  });
});
