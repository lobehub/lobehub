// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { documents, files, knowledgeBaseFiles, knowledgeBases } from '../../../schemas/file';
import { users } from '../../../schemas/user';
import type { LobeChatDatabase } from '../../../type';
import { KnowledgeRepo } from '../index';

const userId = 'tree-health-user';
const otherUserId = 'tree-health-other-user';
const kbId = 'tree-health-kb';
const otherKbId = 'tree-health-other-kb';

const serverDB: LobeChatDatabase = await getTestDB();

let knowledgeRepo: KnowledgeRepo;

const row = (id: string, extra: Partial<typeof documents.$inferInsert> = {}) => ({
  content: id,
  fileType: 'custom/folder',
  filename: id,
  id,
  knowledgeBaseId: kbId,
  source: 'document',
  sourceType: 'api' as const,
  title: id,
  totalCharCount: id.length,
  totalLineCount: 1,
  userId,
  ...extra,
});

const parentOf = async (id: string) => {
  const [found] = await serverDB
    .select({ parentId: documents.parentId })
    .from(documents)
    .where(eq(documents.id, id));
  return found?.parentId;
};

/**
 * reachable:  root > nested
 * cycle:      loop-a <-> loop-b, with loop-child under loop-a
 * orphan:     orphan (parent lives in another library) > orphan-child
 */
beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  knowledgeRepo = new KnowledgeRepo(serverDB, userId);

  await serverDB.insert(knowledgeBases).values([
    { id: kbId, name: 'KB', userId },
    { id: otherKbId, name: 'Other KB', userId },
  ]);
  await serverDB.insert(files).values({
    fileType: 'custom/document',
    id: 'orphan-file',
    name: 'orphan',
    parentId: null,
    size: 1,
    url: 'internal://document/placeholder',
    userId,
  });
  await serverDB
    .insert(documents)
    .values([
      row('root'),
      row('loop-a'),
      row('loop-b'),
      row('foreign-folder', { knowledgeBaseId: otherKbId }),
    ]);
  await serverDB.insert(documents).values([
    row('nested', { parentId: 'root' }),
    row('loop-child', { fileType: 'custom/document', parentId: 'loop-a' }),
    row('orphan', {
      fileId: 'orphan-file',
      fileType: 'custom/document',
      parentId: 'foreign-folder',
    }),
  ]);
  await serverDB.insert(documents).values(row('orphan-child', { parentId: 'orphan' }));
  await serverDB
    .update(files)
    .set({ parentId: 'foreign-folder' })
    .where(eq(files.id, 'orphan-file'));
  // Close the loop only after both rows exist.
  await serverDB.update(documents).set({ parentId: 'loop-b' }).where(eq(documents.id, 'loop-a'));
  await serverDB.update(documents).set({ parentId: 'loop-a' }).where(eq(documents.id, 'loop-b'));
});

describe('KnowledgeRepo.inspectDocumentTree', () => {
  it('reports cycle and orphan tops and counts everything hidden below them', async () => {
    const health = await knowledgeRepo.inspectDocumentTree(kbId);

    expect(health.cycle.map((item) => item.id).sort()).toEqual(['loop-a', 'loop-b']);
    expect(health.orphan).toEqual([{ id: 'orphan', name: 'orphan', parentId: 'foreign-folder' }]);
    // loop-a, loop-b, loop-child, orphan, orphan-child
    expect(health.unreachable).toBe(5);
  });

  it('reports a healthy library as such', async () => {
    const health = await knowledgeRepo.inspectDocumentTree(otherKbId);

    expect(health).toEqual({ cycle: [], orphan: [], unreachable: 0 });
  });

  it('does not report rows outside the caller’s scope', async () => {
    const health = await new KnowledgeRepo(serverDB, otherUserId).inspectDocumentTree(kbId);

    expect(health).toEqual({ cycle: [], orphan: [], unreachable: 0 });
  });
});

describe('KnowledgeRepo.reRootUnreachableDocuments', () => {
  it('re-roots the tops so the whole library is reachable again', async () => {
    const result = await knowledgeRepo.reRootUnreachableDocuments(kbId);

    expect(result).toEqual({ repaired: 3 });
    expect(await knowledgeRepo.inspectDocumentTree(kbId)).toEqual({
      cycle: [],
      orphan: [],
      unreachable: 0,
    });
    // Children keep their parent and come back with it.
    expect(await parentOf('loop-child')).toBe('loop-a');
    expect(await parentOf('orphan-child')).toBe('orphan');
    expect(await parentOf('nested')).toBe('root');
  });

  it('moves a re-rooted note’s mirror file to the root with it', async () => {
    await knowledgeRepo.reRootUnreachableDocuments(kbId);

    const [file] = await serverDB
      .select({ parentId: files.parentId })
      .from(files)
      .where(eq(files.id, 'orphan-file'));
    expect(file.parentId).toBeNull();
  });

  it('is a no-op on a healthy library', async () => {
    expect(await knowledgeRepo.reRootUnreachableDocuments(otherKbId)).toEqual({ repaired: 0 });
  });
});

/**
 * An uploaded file's page: `file_id` set, no `knowledge_base_id`, filed into
 * the library through `knowledge_base_files`.
 */
describe('uploaded-file pages', () => {
  const uploadedFile = async (id: string, libraries: string[]) => {
    await serverDB.insert(files).values({
      fileType: 'application/pdf',
      id,
      name: `${id}.pdf`,
      size: 1,
      url: `s3://${id}`,
      userId,
    });
    await serverDB
      .insert(knowledgeBaseFiles)
      .values(libraries.map((knowledgeBaseId) => ({ fileId: id, knowledgeBaseId, userId })));
    await serverDB.insert(documents).values(
      row(`docs_${id}`, {
        fileId: id,
        fileType: 'application/pdf',
        knowledgeBaseId: null,
        sourceType: 'file',
      }),
    );
  };

  it('reports and repairs a self-parented uploaded page', async () => {
    await uploadedFile('pdf-self', [kbId]);
    await serverDB
      .update(documents)
      .set({ parentId: 'docs_pdf-self' })
      .where(eq(documents.id, 'docs_pdf-self'));
    await serverDB.update(files).set({ parentId: 'docs_pdf-self' }).where(eq(files.id, 'pdf-self'));

    const health = await knowledgeRepo.inspectDocumentTree(kbId);
    expect(health.cycle.map((item) => item.id)).toContain('docs_pdf-self');

    await knowledgeRepo.reRootUnreachableDocuments(kbId);

    expect(await parentOf('docs_pdf-self')).toBeNull();
    const [file] = await serverDB
      .select({ parentId: files.parentId })
      .from(files)
      .where(eq(files.id, 'pdf-self'));
    expect(file.parentId).toBeNull();
  });

  it('counts an uploaded page in a library folder as reachable', async () => {
    await uploadedFile('pdf-filed', [kbId]);
    await serverDB
      .update(documents)
      .set({ parentId: 'root' })
      .where(eq(documents.id, 'docs_pdf-filed'));

    const health = await knowledgeRepo.inspectDocumentTree(kbId);
    expect(health.unreachable).toBe(5);
  });

  it('leaves a page placed in another library the same file is filed in', async () => {
    await uploadedFile('pdf-shared', [kbId, otherKbId]);
    await serverDB
      .update(documents)
      .set({ parentId: 'foreign-folder' })
      .where(eq(documents.id, 'docs_pdf-shared'));

    const health = await knowledgeRepo.inspectDocumentTree(kbId);
    expect(health.orphan.map((item) => item.id)).not.toContain('docs_pdf-shared');

    await knowledgeRepo.reRootUnreachableDocuments(kbId);
    expect(await parentOf('docs_pdf-shared')).toBe('foreign-folder');
  });
});
