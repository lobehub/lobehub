// @vitest-environment node
import { FileSource } from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  documents,
  files,
  messagePlugins,
  messages,
  messagesFiles,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { FileDeletionRepository } from '../index';
import {
  fileNotShownByToolCallOrWork,
  findFileIdsShownByToolCallOrWork,
} from '../toolResultImages';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'tool-images-user';
const memberId = 'tool-images-member';
const workspaceId = 'tool-images-ws';

const cleanup = async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(workspaces);
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: memberId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Images', primaryOwnerId: userId, slug: workspaceId });
});

afterEach(cleanup);

const addFiles = (
  ids: string[],
  params: { owner?: string; source?: FileSource; workspaceId?: string } = {},
) =>
  serverDB.insert(files).values(
    ids.map((id) => ({
      fileType: 'image/png',
      id,
      name: id,
      size: 1,
      source: params.source ?? FileSource.ToolResult,
      url: `files/${id}`,
      userId: params.owner ?? userId,
      workspaceId: params.workspaceId,
    })),
  );

const addToolCall = async (
  id: string,
  state: unknown,
  params: { owner?: string; workspaceId?: string } = {},
) => {
  const owner = { userId: params.owner ?? userId, workspaceId: params.workspaceId };
  await serverDB.insert(messages).values({ id, role: 'tool', ...owner });
  await serverDB.insert(messagePlugins).values({ id, state: state as object, ...owner });
};

const remaining = async () =>
  (await serverDB.select({ id: files.id }).from(files)).map(({ id }) => id).sort();

const OWNER_INDEXES = [
  'message_plugins_user_id_idx',
  'message_plugins_workspace_id_idx',
  'message_plugins_user_id_with_files_idx',
  'message_plugins_workspace_id_with_files_idx',
];

/**
 * The plan of `query` when `index` is the only owner index left. On a table this
 * small the candidates cost the same, so which one Postgres picks is arbitrary;
 * what the test can prove is that the query is able to use this one.
 */
const planWithOnly = (index: string, query: SQL) =>
  serverDB
    .transaction(async (trx) => {
      for (const other of OWNER_INDEXES.filter((name) => name !== index))
        await trx.execute(sql`DROP INDEX ${sql.identifier(other)}`);
      await trx.execute(sql`SET LOCAL enable_seqscan = off`);
      const { rows } = (await trx.execute(sql`EXPLAIN ${query}`)) as unknown as {
        rows: Record<string, string>[];
      };
      throw Object.assign(new Error('rollback'), { plan: JSON.stringify(rows) });
    })
    .catch((error: Error & { plan?: string }) => {
      if (error.plan === undefined) throw error;
      return error.plan;
    });

describe('files shown by tool calls', () => {
  it('finds images and single files whatever else the state holds', async () => {
    await addToolCall('images', { images: [null, { fileId: 'a' }, { url: 'x' }, { fileId: 'b' }] });
    await addToolCall('file', { content: 'done', fileId: 'c' });
    await addToolCall('both', { fileId: 'd', images: [] });
    await addToolCall('odd', { fileId: null, images: 'none' });
    await addToolCall('list', ['images', 'fileId']);
    await addToolCall('plain', { content: 'e' });
    await addToolCall('empty', null);

    const shown = await findFileIdsShownByToolCallOrWork(serverDB, { userId }, [
      ...'abcde',
      'none',
    ]);

    expect([...shown].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('gives the same answer per file as in one batch', async () => {
    await addFiles(['kept-image', 'kept-file', 'unused']);
    await addToolCall('images', { images: [{ fileId: 'kept-image' }] });
    await addToolCall('file', { fileId: 'kept-file' });

    const unused = await serverDB
      .select({ id: files.id })
      .from(files)
      .where(fileNotShownByToolCallOrWork(serverDB));

    expect(unused).toEqual([{ id: 'unused' }]);
  });

  it('reads tool calls through the indexes of the ones that name a file', async () => {
    const queries: SQL[] = [];
    const recorder = { execute: async (query: SQL) => (queries.push(query), []) };
    await findFileIdsShownByToolCallOrWork(recorder as never, { userId, workspaceId }, ['a']);

    expect(queries).toHaveLength(4);
    const byUser = 'message_plugins_user_id_with_files_idx';
    const byWorkspace = 'message_plugins_workspace_id_with_files_idx';
    expect(await planWithOnly(byUser, queries[0])).toContain(byUser);
    expect(await planWithOnly(byWorkspace, queries[2])).toContain(byWorkspace);
  });
});

describe('deleteUnreferencedToolResultFiles', () => {
  it('deletes only tool-result files that nothing uses', async () => {
    await addFiles(['unused', 'shown', 'attached', 'parsed']);
    await addFiles(['upload'], { source: FileSource.PageEditor });
    await addToolCall('copy', { images: [{ fileId: 'shown' }] });
    await serverDB.insert(messagesFiles).values({ fileId: 'attached', messageId: 'copy', userId });
    await serverDB.insert(documents).values({
      fileId: 'parsed',
      fileType: 'image/png',
      source: 'files/parsed',
      sourceType: 'api',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    });

    await new FileDeletionRepository(serverDB, userId).deleteUnreferencedToolResultFiles([
      'unused',
      'shown',
      'attached',
      'parsed',
      'upload',
    ]);

    expect(await remaining()).toEqual(['attached', 'parsed', 'shown', 'upload']);
  });

  it('keeps another member’s file their own tool call still shows', async () => {
    await addFiles(['member-shown', 'member-unused'], { owner: memberId, workspaceId });
    // The member's personal conversation, outside the workspace the caller deletes in.
    await addToolCall('personal', { images: [{ fileId: 'member-shown' }] }, { owner: memberId });
    await serverDB.update(files).set({ visibility: 'public' });

    await new FileDeletionRepository(
      serverDB,
      userId,
      workspaceId,
    ).deleteUnreferencedToolResultFiles(['member-shown', 'member-unused']);

    expect(await remaining()).toEqual(['member-shown']);
  });
});
