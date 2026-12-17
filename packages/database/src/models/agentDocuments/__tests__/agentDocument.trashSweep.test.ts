// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentDocumentModel } from '../agentDocument';
import { listExpiredTrash } from '../agentDocument/queries';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-document-trash-sweep-user';
const agentId = 'agent-document-trash-sweep-agent';

let agentDocumentModel: AgentDocumentModel;

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values([{ id: userId }]);
  await serverDB.insert(agents).values([{ id: agentId, userId }]);
  agentDocumentModel = new AgentDocumentModel(serverDB, userId);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

/** Creates a binding and returns its `agent_documents.id`, trashed at `deletedAt`. */
const createTrashedBinding = async (filename: string, deletedAt: Date | null) => {
  const created = await agentDocumentModel.create(agentId, filename, `content of ${filename}`);
  const [row] = await serverDB
    .select({ id: agentDocuments.id })
    .from(agentDocuments)
    .where(eq(agentDocuments.documentId, created.documentId));
  if (deletedAt) {
    await serverDB.update(agentDocuments).set({ deletedAt }).where(eq(agentDocuments.id, row.id));
  }
  return row.id;
};

describe('AgentDocumentModel.listExpiredTrash', () => {
  it('returns trashed bindings past the cutoff oldest first, and honours the limit', async () => {
    const older = await createTrashedBinding('older.md', new Date('2026-01-01T00:00:00.000Z'));
    const newer = await createTrashedBinding('newer.md', new Date('2026-01-05T00:00:00.000Z'));
    // Still inside the recycle bin: the sweep must leave it alone.
    await createTrashedBinding('kept.md', new Date('2026-01-20T00:00:00.000Z'));
    // Never trashed at all.
    await createTrashedBinding('live.md', null);

    const deletedBefore = new Date('2026-01-10T00:00:00.000Z');

    const expired = await AgentDocumentModel.listExpiredTrash(serverDB, {
      deletedBefore,
      limit: 10,
    });
    expect(expired.map((row) => row.id)).toEqual([older, newer]);
    expect(expired[0]).toMatchObject({ agentId, userId, workspaceId: null });

    // A bounded sweep drains the backlog from the oldest end.
    const firstBatch = await listExpiredTrash(serverDB, { deletedBefore, limit: 1 });
    expect(firstBatch.map((row) => row.id)).toEqual([older]);
  });
});
