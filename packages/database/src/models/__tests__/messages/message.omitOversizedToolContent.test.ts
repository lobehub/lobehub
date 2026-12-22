// @vitest-environment node
import { projectToolViewModels } from '@lobechat/tool-view-model';
import { MessageGroupType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messageGroups, messagePlugins, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
import { OVERSIZED_TOOL_CONTENT_BYTES } from '../../message/viewModelToolContent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'omit-oversized-tool-content-user';
const topicId = 'ootc-topic';
const messageModel = new MessageModel(serverDB, userId);

const sized = (label: string, size: number) => `${label}:`.padEnd(size, 'x');
const OVER = OVERSIZED_TOOL_CONTENT_BYTES + 1;
const UNDER = OVERSIZED_TOOL_CONTENT_BYTES;

interface Row {
  apiName?: string;
  content: string;
  id: string;
  identifier?: string;
  role: 'assistant' | 'tool' | 'user';
  state?: unknown;
}

const rows: Row[] = [
  { content: 'hi', id: 'user', role: 'user' },
  // Not a tool result: the body is the answer itself and stays.
  { content: sized('answer', OVER), id: 'assistant-big', role: 'assistant' },
  // No projector: the body is all it has.
  {
    apiName: 'search',
    content: sized('mcp body', OVER),
    id: 'mcp-big',
    identifier: 'some-mcp',
    role: 'tool',
    state: { kept: true },
  },
  {
    apiName: 'search',
    content: sized('mcp body', UNDER),
    id: 'mcp-small',
    identifier: 'some-mcp',
    role: 'tool',
    state: { kept: true },
  },
  // Projectors that look at the body or at the state the SQL also reduces.
  {
    apiName: 'runCommand',
    content: sized('run body', OVER),
    id: 'run-big',
    identifier: 'lobe-local-system',
    role: 'tool',
    state: { exitCode: 0, stdout: sized('stdout', 100), success: true },
  },
  {
    apiName: 'readFile',
    content: sized('file body', OVER),
    id: 'file-big',
    identifier: 'lobe-local-system',
    role: 'tool',
    state: { charCount: 10, content: sized('file', 100), path: '/a.ts' },
  },
  {
    apiName: 'crawlSinglePage',
    content: sized('crawl body', OVER),
    id: 'crawl-big',
    identifier: 'lobe-web-browsing',
    role: 'tool',
    state: { results: [{ data: { content: sized('page', 300), length: 300, title: 'A' } }] },
  },
];

const toolRows = rows.filter((row) => row.role === 'tool');

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB.insert(messages).values(
    rows.map((row, index) => ({
      content: row.content,
      createdAt: new Date(2024, 0, 1, 0, index),
      id: row.id,
      role: row.role,
      topicId,
      userId,
    })),
  );
  await serverDB.insert(messagePlugins).values(
    toolRows.map((row) => ({
      apiName: row.apiName,
      id: row.id,
      identifier: row.identifier,
      state: row.state as Record<string, unknown>,
      toolCallId: `tc-${row.id}`,
      userId,
    })),
  );
});

afterEach(async () => {
  await serverDB.delete(messageGroups).where(eq(messageGroups.userId, userId));
  await serverDB.delete(users).where(eq(users.id, userId));
});

const byId = <T extends { id: string }>(list: T[], id: string) =>
  list.find((message) => message.id === id) as any;

const projectedRead = { omitOversizedToolContent: true, topicId, viewModelPluginState: true };

describe('MessageModel omitOversizedToolContent', () => {
  it('leaves an oversized tool body in the database and pins its length', async () => {
    const result = await messageModel.query(projectedRead);

    for (const id of ['mcp-big', 'run-big', 'file-big', 'crawl-big']) {
      const message = byId(result, id);
      expect(message.content, id).toBe('');
      expect(message.contentLength, id).toBe(OVER);
      expect(message.payloadOmitted, id).toBe('render');
    }
    expect(byId(result, 'mcp-big').pluginState).toEqual({ kept: true });
    expect(result.some((message) => 'omittedToolContentLength' in message)).toBe(false);
  });

  it('returns a tool body at the limit and every non-tool body whole', async () => {
    const result = await messageModel.query(projectedRead);

    expect(byId(result, 'mcp-small').content).toBe(sized('mcp body', UNDER));
    expect(byId(result, 'mcp-small')).not.toHaveProperty('payloadOmitted');
    expect(byId(result, 'assistant-big').content).toBe(sized('answer', OVER));
    expect(byId(result, 'assistant-big')).not.toHaveProperty('contentLength');
  });

  it('projects to exactly what a full read projects to', async () => {
    const full = await messageModel.query({ topicId });
    const omitted = await messageModel.query(projectedRead);

    expect(projectToolViewModels(omitted)).toEqual(projectToolViewModels(full));
  });

  it('changes nothing without the flag', async () => {
    for (const result of [
      await messageModel.query({ topicId }),
      await messageModel.query({ topicId, viewModelPluginState: true }),
    ]) {
      for (const row of rows) {
        expect(byId(result, row.id).content, row.id).toBe(row.content);
        expect(byId(result, row.id), row.id).not.toHaveProperty('payloadOmitted');
      }
    }
  });

  it('applies to the cursor page read', async () => {
    const page = await messageModel.queryTopicMessagesByCursor(projectedRead);

    expect(byId(page.messages, 'mcp-big').content).toBe('');
    expect(byId(page.messages, 'mcp-big').contentLength).toBe(OVER);
    expect(byId(page.messages, 'mcp-small').content).toBe(sized('mcp body', UNDER));
  });

  it('applies to the members a message group hydrates', async () => {
    await serverDB.insert(messageGroups).values({
      content: 'Summary',
      createdAt: new Date(2024, 0, 2),
      id: 'ootc-group',
      topicId,
      type: MessageGroupType.Compression,
      userId,
    });
    await serverDB
      .update(messages)
      .set({ messageGroupId: 'ootc-group' })
      .where(eq(messages.topicId, topicId));

    const membersOf = (list: any[]) =>
      list.find((message) => message.role === 'compressedGroup').compressedMessages;
    const full = await messageModel.query({ topicId });
    const omitted = await messageModel.query(projectedRead);

    expect(byId(membersOf(full), 'mcp-big').content).toBe(sized('mcp body', OVER));
    expect(byId(membersOf(omitted), 'mcp-big').content).toBe('');
    expect(byId(membersOf(omitted), 'mcp-big').contentLength).toBe(OVER);
    expect(projectToolViewModels(omitted)).toEqual(projectToolViewModels(full));
  });
});
