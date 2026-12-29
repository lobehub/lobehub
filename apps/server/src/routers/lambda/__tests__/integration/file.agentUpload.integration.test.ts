// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  globalFiles,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileModel } from '@/database/models/file';

import { fileRouter } from '../../file';
import { cleanupTestUser, createTestUser } from './setup';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFileAccessUrl: vi.fn(async ({ id }: { id: string }) => `https://files.test/f/${id}`),
      getFileMetadata: vi.fn(async () => ({ contentLength: 5, contentType: 'text/plain' })),
    };
  }),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const WORKSPACE = 'ws-agent-upload';
const OPERATION = 'op_agent_upload';
const CONTENT = {
  fileType: 'text/plain',
  size: 5,
  url: 'files/agent-upload-hash.txt',
};
const HASH = 'agent-upload-hash';

describe('fileRouter.createFile under the token of an agent run', () => {
  let db: LobeChatDatabase;
  let owner: string;
  let member: string;

  // The first getTestDB() call runs the migrations, which can exceed the default hook timeout.
  beforeAll(async () => {
    db = await getTestDB();
    testDB = db;
  }, 60_000);

  beforeEach(async () => {
    [owner, member] = await Promise.all([createTestUser(db), createTestUser(db)]);
    await db.insert(workspaces).values({
      id: WORKSPACE,
      name: 'Agent upload',
      primaryOwnerId: owner,
      slug: WORKSPACE,
    });
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId: owner, workspaceId: WORKSPACE },
      { role: 'member', userId: member, workspaceId: WORKSPACE },
    ]);
    // Content that is stored already needs no upload session.
    await db.insert(globalFiles).values({ ...CONTENT, creator: owner, hashId: HASH });
  });

  afterEach(async () => {
    await db.delete(workspaces).where(eq(workspaces.id, WORKSPACE));
    await db.delete(globalFiles).where(eq(globalFiles.hashId, HASH));
    await Promise.all([owner, member].map((id) => cleanupTestUser(db, id)));
  });

  const upload = async (
    agentVisibility: 'private' | 'public',
    input: { conversationAgentId?: string },
  ) => {
    await db.insert(agents).values({
      id: 'agt_agent_upload',
      userId: owner,
      visibility: agentVisibility,
      workspaceId: WORKSPACE,
    });
    await db.insert(agentOperations).values({
      agentId: 'agt_agent_upload',
      id: OPERATION,
      status: 'running',
      userId: owner,
      workspaceId: WORKSPACE,
    });

    const { id } = await fileRouter
      .createCaller({
        heteroOperationCapabilities: ['hetero:ingest'],
        heteroOperationScope: OPERATION,
        userId: owner,
        workspaceId: WORKSPACE,
      } as any)
      .createFile({
        ...CONTENT,
        ...input,
        hash: HASH,
        metadata: {},
        name: 'report.txt',
      });
    const read = (userId: string) => new FileModel(db, userId, WORKSPACE).findById(id);
    return { asMember: await read(member), asOwner: await read(owner) };
  };

  it('lets the members of a public agent open the file it uploads', async () => {
    const { asMember } = await upload('public', { conversationAgentId: 'agt_agent_upload' });
    expect(asMember).toMatchObject({ name: 'report.txt', visibility: 'public' });
  });

  it.each([
    ['a private agent uploads', 'private' as const, { conversationAgentId: 'agt_agent_upload' }],
    ['the run stores for a tool result', 'public' as const, {}],
  ])('keeps to its owner a file %s', async (_label, visibility, input) => {
    const { asMember, asOwner } = await upload(visibility, input);
    expect(asMember).toBeUndefined();
    expect(asOwner).toMatchObject({ visibility: 'private' });
  });
});
