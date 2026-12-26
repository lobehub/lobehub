// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, documents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentDocumentModel, PolicyLoad } from '../agentDocument';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-document-policy-load-user';
const agentId = 'agent-document-policy-load-agent';

let agentDocumentModel: AgentDocumentModel;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
  agentDocumentModel = new AgentDocumentModel(serverDB, userId);
});

describe('AgentDocumentModel.associate policyLoad', () => {
  it('stores the policyLoad passed by the caller', async () => {
    const [doc] = await serverDB
      .insert(documents)
      .values({
        content: 'policy content',
        fileType: 'article',
        filename: 'policy.html',
        source: 'https://example.com/policy',
        sourceType: 'web',
        title: 'Policy Page',
        totalCharCount: 14,
        totalLineCount: 1,
        userId,
      })
      .returning();

    const result = await agentDocumentModel.associate({
      agentId,
      documentId: doc!.id,
      policyLoad: PolicyLoad.ALWAYS,
    });

    const [row] = await serverDB
      .select()
      .from(agentDocuments)
      .where(eq(agentDocuments.id, result.id));

    expect(row?.policyLoad).toBe(PolicyLoad.ALWAYS);
  });
});
