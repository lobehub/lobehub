// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { agentDocuments, agents, documents, users } from '@/database/schemas';
import type * as HeadlessEditorModule from '@/server/services/agentDocuments/headlessEditor';
import { exportEditorDataSnapshot } from '@/server/services/agentDocuments/headlessEditor';

import { revokedContextSources } from './index';

vi.mock('@/server/services/agentDocuments/headlessEditor', async (importOriginal) => {
  const original = await importOriginal<typeof HeadlessEditorModule>();
  return { ...original, exportEditorDataSnapshot: vi.fn(original.exportEditorDataSnapshot) };
});

const db = await getTestDB();
const userId = 'read-documents-user';
const strangerId = 'read-documents-stranger';
const agentId = 'read-documents-agent';
const otherAgentId = 'read-documents-other-agent';
const ctx = { agentId, db, userId };
const model = new AgentDocumentModel(db, userId);

const editorData = {
  root: {
    children: [
      {
        children: [{ detail: 0, format: 0, mode: 'normal', style: '', text: 'BODY', type: 'text' }],
        direction: 'ltr',
        format: '',
        indent: 0,
        type: 'paragraph',
        version: 1,
      },
    ],
    direction: 'ltr',
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
};

const clean = async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, strangerId));
};
beforeEach(async () => {
  vi.clearAllMocks();
  await clean();
  await db.insert(users).values([{ id: userId }, { id: strangerId }]);
  await db.insert(agents).values([
    { id: agentId, userId },
    { id: otherAgentId, userId },
  ]);
});
afterEach(clean);

const create = (owner = agentId) =>
  model.create(owner, 'page.md', 'BODY', { editorData: structuredClone(editorData) });
const change = (id: string, values: Partial<typeof agentDocuments.$inferInsert>) =>
  db.update(agentDocuments).set(values).where(eq(agentDocuments.id, id));
const page = async (id: string, owner: string) => {
  await db.insert(documents).values({
    fileType: 'markdown',
    filename: 'page.md',
    id,
    source: 'test://page',
    sourceType: 'agent',
    title: 'Page',
    totalCharCount: 1,
    totalLineCount: 1,
    userId: owner,
  });
  return id;
};
/** Whether an answer that read the document can stay, by each id it can have. */
const kept = async (ids: string[], context = ctx) => {
  const revoked = await revokedContextSources(
    context,
    ids.map((id) => `document-read:${id}`),
  );
  return ids.map((id) => !revoked.includes(`document-read:${id}`));
};

it('does not open a document to see whether it may still be read', async () => {
  const doc = await create();

  expect(await kept([doc.id, doc.documentId])).toEqual([true, true]);
  expect(exportEditorDataSnapshot).not.toHaveBeenCalled();
});

it.each([
  ['lost READ access', (id: string) => change(id, { accessSelf: 0 })],
  ['was removed', (id: string) => change(id, { deletedAt: new Date() })],
  [
    'was permanently deleted',
    (id: string) => db.delete(agentDocuments).where(eq(agentDocuments.id, id)),
  ],
])('judges a document which %s', async (_case, revoke) => {
  const doc = await create();
  await revoke(doc.id);
  // Its page is still the user's own once nothing binds it to the agent.
  const unbound = _case === 'was permanently deleted';

  expect(await kept([doc.id, doc.documentId])).toEqual([false, unbound]);
});

it('judges a document that is not the agent’s', async () => {
  const other = await create(otherAgentId);
  const own = await page('docs_ReadOwnPage', userId);
  const foreign = await page('docs_ReadForeignPage', strangerId);

  expect(await kept([other.id, other.documentId, own, foreign, 'docs_ReadNowhere'])).toEqual([
    false,
    true,
    true,
    false,
    false,
  ]);
});
