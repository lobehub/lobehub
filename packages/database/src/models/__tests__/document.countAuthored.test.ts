// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DocumentModel } from '../document';
import { KnowledgeBaseModel } from '../knowledgeBase';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'doc-count-user-1';
const otherUserId = 'doc-count-user-2';
const workspaceId = 'doc-count-ws-1';

beforeEach(async () => {
  await serverDB.delete(knowledgeBaseFiles);
  await serverDB.delete(documents);
  await serverDB.delete(files);
  await serverDB.delete(knowledgeBases);
  await serverDB.delete(workspaces);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Test WS',
    primaryOwnerId: userId,
    slug: 'test-doc-count-ws',
  });
});

afterEach(async () => {
  await serverDB.delete(knowledgeBaseFiles);
  await serverDB.delete(documents);
  await serverDB.delete(files);
  await serverDB.delete(knowledgeBases);
  await serverDB.delete(workspaces);
  await serverDB.delete(users);
});

describe('DocumentModel.countPersonalAuthoredDocuments', () => {
  it('counts only live personal authored Pages and Notebook documents of the caller', async () => {
    const model = new DocumentModel(serverDB, userId);

    await serverDB.insert(documents).values([
      // Counted: personal Pages and Notebook documents
      {
        content: 'page 1',
        fileType: 'custom/document',
        source: 'document',
        sourceType: 'api',
        title: 'Page 1',
        totalCharCount: 6,
        totalLineCount: 1,
        userId,
      },
      {
        content: '<h1>html</h1>',
        fileType: 'custom/html',
        source: 'document',
        sourceType: 'api',
        title: 'HTML Page',
        totalCharCount: 13,
        totalLineCount: 1,
        userId,
      },
      {
        content: 'report body',
        fileType: 'report',
        source: 'notebook',
        sourceType: 'api',
        title: 'Notebook Report',
        totalCharCount: 11,
        totalLineCount: 1,
        userId,
      },
      {
        content: 'topic note',
        fileType: 'note',
        source: 'notebook',
        sourceType: 'topic',
        title: 'Topic Notebook Note',
        totalCharCount: 10,
        totalLineCount: 1,
        userId,
      },
      // Excluded: soft-deleted document
      {
        content: 'deleted',
        deletedAt: new Date(),
        fileType: 'custom/document',
        isDeleted: true,
        source: 'document',
        sourceType: 'api',
        title: 'Trashed Page',
        totalCharCount: 7,
        totalLineCount: 1,
        userId,
      },
      // Excluded: folder, agent plan, agent doc, verify instruction, skill file
      {
        content: '',
        fileType: 'custom/folder',
        source: '',
        sourceType: 'api',
        title: 'Folder',
        totalCharCount: 0,
        totalLineCount: 0,
        userId,
      },
      {
        content: 'plan',
        fileType: 'agent/plan',
        source: 'notebook',
        sourceType: 'api',
        title: 'Plan',
        totalCharCount: 4,
        totalLineCount: 1,
        userId,
      },
      {
        content: 'skill',
        fileType: 'skills/index',
        source: 'skill',
        sourceType: 'api',
        title: 'SKILL.md',
        totalCharCount: 5,
        totalLineCount: 1,
        userId,
      },
      // Excluded: web crawl cache, parsed file, agent artifact
      {
        content: 'web',
        fileType: 'article',
        source: 'https://example.com',
        sourceType: 'web',
        title: 'Web Article',
        totalCharCount: 3,
        totalLineCount: 1,
        userId,
      },
      {
        content: 'parsed pdf',
        fileType: 'custom/document',
        source: 'file://a.pdf',
        sourceType: 'file',
        title: 'Parsed File',
        totalCharCount: 10,
        totalLineCount: 1,
        userId,
      },
      {
        content: 'agent memory',
        fileType: 'agent/document',
        source: 'agent',
        sourceType: 'agent',
        title: 'SOUL.md',
        totalCharCount: 12,
        totalLineCount: 1,
        userId,
      },
      // Excluded: workspace document created by the same user
      {
        content: 'ws doc',
        fileType: 'custom/document',
        source: 'document',
        sourceType: 'api',
        title: 'Workspace Page',
        totalCharCount: 6,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
      // Excluded: another user's personal document
      {
        content: 'other user doc',
        fileType: 'custom/document',
        source: 'document',
        sourceType: 'api',
        title: 'Other User Page',
        totalCharCount: 14,
        totalLineCount: 1,
        userId: otherUserId,
      },
    ]);

    expect(await model.countPersonalAuthoredDocuments()).toBe(4);
    expect(await new DocumentModel(serverDB, otherUserId).countPersonalAuthoredDocuments()).toBe(1);
  });

  it('counts authored documents inside a folder subtree and a knowledge base', async () => {
    const wsDocModel = new DocumentModel(serverDB, userId, workspaceId);
    const wsKbModel = new KnowledgeBaseModel(serverDB, userId, workspaceId);

    const [folder] = await serverDB
      .insert(documents)
      .values({
        content: '',
        fileType: 'custom/folder',
        source: '',
        sourceType: 'api',
        title: 'Root Folder',
        totalCharCount: 0,
        totalLineCount: 0,
        userId,
        workspaceId,
      })
      .returning();

    await serverDB.insert(documents).values([
      {
        content: 'child 1',
        fileType: 'custom/document',
        parentId: folder!.id,
        source: 'document',
        sourceType: 'api',
        title: 'Child Page 1',
        totalCharCount: 7,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
      {
        content: 'child 2',
        fileType: 'custom/html',
        parentId: folder!.id,
        source: 'document',
        sourceType: 'api',
        title: 'Child HTML Page',
        totalCharCount: 7,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
      {
        content: 'parsed child',
        fileType: 'custom/document',
        parentId: folder!.id,
        source: 'file://a.pdf',
        sourceType: 'file',
        title: 'Parsed File',
        totalCharCount: 12,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
    ]);

    expect(await wsDocModel.countAuthoredDocumentsInSubtree(folder!.id)).toBe(2);

    const kb = await wsKbModel.create({ name: 'Team KB' });
    const [uploadedFile] = await serverDB
      .insert(files)
      .values({
        fileType: 'application/pdf',
        name: 'guide.pdf',
        size: 128,
        url: 'files/guide.pdf',
        userId,
        workspaceId,
      })
      .returning();
    await serverDB.insert(knowledgeBaseFiles).values({
      fileId: uploadedFile!.id,
      knowledgeBaseId: kb!.id,
      userId,
    });
    await serverDB.insert(documents).values([
      {
        content: 'kb page',
        fileType: 'custom/document',
        knowledgeBaseId: kb!.id,
        source: 'document',
        sourceType: 'api',
        title: 'KB Page',
        totalCharCount: 7,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
      {
        content: '',
        fileType: 'custom/folder',
        knowledgeBaseId: kb!.id,
        source: '',
        sourceType: 'api',
        title: 'KB Folder',
        totalCharCount: 0,
        totalLineCount: 0,
        userId,
        workspaceId,
      },
      {
        content: 'parsed pdf',
        fileId: uploadedFile!.id,
        fileType: 'application/pdf',
        source: 'files/guide.pdf',
        sourceType: 'file',
        title: 'guide.pdf',
        totalCharCount: 10,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
    ]);

    expect(await wsKbModel.countAuthoredDocuments(kb!.id)).toBe(1);
  });

  it('counts authored documents of a knowledge base that has no attached files', async () => {
    const wsKbModel = new KnowledgeBaseModel(serverDB, userId, workspaceId);
    const kb = await wsKbModel.create({ name: 'Docs Only KB' });

    await serverDB.insert(documents).values([
      {
        content: 'kb page',
        fileType: 'custom/document',
        knowledgeBaseId: kb!.id,
        source: 'document',
        sourceType: 'api',
        title: 'KB Page',
        totalCharCount: 7,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
      {
        content: 'draft',
        fileType: 'custom/document',
        isDeleted: true,
        knowledgeBaseId: kb!.id,
        source: 'document',
        sourceType: 'api',
        title: 'Trashed Page',
        totalCharCount: 5,
        totalLineCount: 1,
        userId,
        workspaceId,
      },
    ]);

    expect(await wsKbModel.countAuthoredDocuments(kb!.id)).toBe(1);
  });
});
