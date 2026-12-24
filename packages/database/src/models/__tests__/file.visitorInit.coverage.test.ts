// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  files,
  filesToSessions,
  messages,
  messagesFiles,
  sessions,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();

const creatorId = 'file-visitor-coverage-creator';
const visitorId = 'file-visitor-coverage-visitor';
const workspaceId = 'file-visitor-coverage-workspace';
const sessionId = 'file-visitor-coverage-session';
const topicId = 'file-visitor-coverage-topic';

const fileModel = new FileModel(serverDB, creatorId);

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: creatorId }, { id: visitorId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'File visitor coverage',
    primaryOwnerId: creatorId,
    slug: workspaceId,
  });
  await serverDB.insert(sessions).values({ id: sessionId, userId: creatorId });
  await serverDB.insert(topics).values({ id: topicId, sessionId, userId: creatorId });
});

afterEach(async () => {
  await serverDB.delete(files).where(inArray(files.userId, [creatorId, visitorId]));
  await serverDB.delete(users).where(inArray(users.id, [creatorId, visitorId]));
});

describe('FileModel.moveToLibrary', () => {
  it('returns no ids for an empty list', async () => {
    await expect(fileModel.moveToLibrary([])).resolves.toEqual([]);
  });
});

describe('FileModel.findFilesToInitInSandbox (visitor-funded run)', () => {
  it("mounts only the visitor's own attachment, never the creator's file or the session's", async () => {
    await serverDB.insert(messages).values({
      content: 'attached by the visitor',
      id: 'fv-coverage-msg',
      role: 'user',
      topicId,
      userId: creatorId,
    });
    await serverDB.insert(files).values([
      {
        fileType: 'text/plain',
        id: 'fv-visitor-file',
        name: 'visitor.txt',
        size: 1,
        url: 'k-visitor',
        userId: visitorId,
      },
      {
        fileType: 'text/plain',
        id: 'fv-creator-file',
        name: 'creator.txt',
        size: 2,
        url: 'k-creator',
        userId: creatorId,
      },
      {
        fileType: 'text/plain',
        id: 'fv-session-file',
        name: 'session.txt',
        size: 3,
        url: 'k-session',
        userId: creatorId,
      },
    ]);
    await serverDB.insert(messagesFiles).values([
      { fileId: 'fv-visitor-file', messageId: 'fv-coverage-msg', userId: creatorId },
      { fileId: 'fv-creator-file', messageId: 'fv-coverage-msg', userId: creatorId },
    ]);
    await serverDB.insert(filesToSessions).values({
      fileId: 'fv-session-file',
      sessionId,
      userId: creatorId,
    });

    const result = await fileModel.findFilesToInitInSandbox(topicId, { userId: visitorId });

    expect(result.map((file) => file.id)).toEqual(['fv-visitor-file']);
  });
});
