import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, messageTranslates, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-sanitize-null-bytes-user';
const topicId = 'message-sanitize-null-bytes-topic';
const messageModel = new MessageModel(serverDB, userId);

const readMessage = async (id: string) =>
  (await serverDB.query.messages.findFirst({ where: eq(messages.id, id) }))!;

const readPlugin = async (id: string) =>
  (await serverDB.query.messagePlugins.findFirst({ where: eq(messagePlugins.id, id) }))!;

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('MessageModel null-byte and lone-surrogate sanitization', () => {
  // Regression: DeepSeek reasoning containing a U+0000 byte caused PostgreSQL
  // 22P05 on MessageModel.update, silently failing the whole assistant update.
  it('sanitizes reasoning and all text/jsonb fields on MessageModel.update', async () => {
    await serverDB.insert(messages).values({
      content: '...',
      id: 'asst-update',
      role: 'assistant',
      topicId,
      userId,
    });

    const loneSurrogate = '好😀'.slice(0, 2);
    const result = await messageModel.update('asst-update', {
      content: `answer\u0000text ${loneSurrogate} literal:\\u0000`,
      editorData: { text: 'doc\u0000body' } as any,
      error: { message: 'err\u0000msg', type: 'InvalidProviderAPIKey' } as any,
      metadata: { note: 'mont\u0000e9e' } as any,
      reasoning: { content: `step 274\u0000thought ${loneSurrogate} literal:\\u0000` },
      search: {
        citations: [{ title: 't\u00001', url: 'https://example.com' }],
        searchQueries: ['q\u00001'],
      },
      tools: [
        {
          apiName: 'bash',
          arguments: '{"cmd":"echo a\u0000b"}',
          id: 'call-1',
          identifier: 'local',
          type: 'default',
        },
      ],
    });

    expect(result).toEqual({ success: true });
    const row = await readMessage('asst-update');
    expect(row.content).toBe('answertext 好\uFFFD literal:\\u0000');
    expect(row.reasoning).toEqual({ content: 'step 274thought 好\uFFFD literal:\\u0000' });
    expect(row.metadata).toEqual({ note: 'montée' });
    expect(row.search).toEqual({
      citations: [{ title: 't1', url: 'https://example.com' }],
      searchQueries: ['q1'],
    });
    expect(row.error).toEqual({ message: 'errmsg', type: 'InvalidProviderAPIKey' });
    expect(row.editorData).toEqual({ text: 'docbody' });
    expect(row.tools).toEqual([
      {
        apiName: 'bash',
        arguments: '{"cmd":"echo ab"}',
        id: 'call-1',
        identifier: 'local',
        type: 'default',
      },
    ]);
  });

  it('sanitizes content, reasoning, and metadata on MessageModel.updateStreamedContent', async () => {
    await serverDB.insert(messages).values({
      content: '',
      id: 'asst-stream',
      role: 'assistant',
      topicId,
      userId,
    });

    const loneSurrogate = '😀'.slice(0, 1);
    const result = await messageModel.updateStreamedContent('asst-stream', {
      content: `chunk\u0000${loneSurrogate}`,
      metadata: { operationId: 'op\u0000-1' },
      reasoning: { content: `think\u0000${loneSurrogate}` },
      reasoningSeq: 1,
      textSeq: 1,
    });

    expect(result).toEqual({ applied: true });
    const row = await readMessage('asst-stream');
    expect(row.content).toBe('chunk\uFFFD');
    expect(row.reasoning).toEqual({ content: 'think\uFFFD' });
    expect(row.metadata).toMatchObject({ operationId: 'op-1' });
  });

  it('sanitizes metadata on MessageModel.updateMetadata and approval content/intervention on resolveHumanApproval', async () => {
    await serverDB.insert(messages).values([
      {
        content: 'initial',
        id: 'msg-content-meta',
        role: 'assistant',
        topicId,
        userId,
      },
      {
        content: '',
        id: 'msg-approval-tool',
        role: 'tool',
        topicId,
        userId,
      },
    ]);
    await serverDB.insert(messagePlugins).values({
      apiName: 'bash',
      arguments: '{}',
      id: 'msg-approval-tool',
      identifier: 'shell',
      intervention: { batchId: 'b-1', itemIndex: 0, operationId: 'op-1', status: 'pending' } as any,
      toolCallId: 'call-approval-1',
      type: 'default',
      userId,
    });

    await messageModel.updateMetadata('msg-content-meta', { label: 'meta\u0000val' });
    expect((await readMessage('msg-content-meta')).metadata).toEqual({ label: 'metaval' });

    await messageModel.resolveHumanApproval(
      [
        {
          content: 'rejected\u0000reason',
          id: 'msg-approval-tool',
          intervention: {
            rejectedReason: 'bad\u0000command',
            resolutionRequestId: 'req-1',
            status: 'rejected',
          },
          pluginError: { message: 'fail\u0000ure' },
          pluginState: { step: 'p\u0000atch' },
        },
      ],
      { publishResult: true },
    );

    expect((await readMessage('msg-approval-tool')).content).toBe('rejectedreason');
    const plugin = await readPlugin('msg-approval-tool');
    expect(plugin.intervention).toMatchObject({
      rejectedReason: 'badcommand',
      status: 'rejected',
    });
    expect(plugin.error).toEqual({ message: 'failure' });
    expect(plugin.state).toEqual({ step: 'patch' });
  });

  it('sanitizes reasoning, metadata, tools, and pluginIntervention on MessageModel.create while preserving timestamps', async () => {
    const createdAt = Date.parse('2026-06-01T00:00:00.000Z');
    const created = await messageModel.create({
      content: 'hello\u0000',
      createdAt,
      error: { message: 'bad\u0000err', type: 'UnknownChatFetchError' } as any,
      metadata: { tag: 'm\u00001' } as any,
      plugin: {
        apiName: 'run\u0000Cmd',
        arguments: '{"a":"x\u0000y"}',
        identifier: 'tool\u0000Id',
        type: 'default',
      },
      pluginIntervention: { rejectedReason: 'bad\u0000input', status: 'rejected' } as any,
      reasoning: { content: 'r\u00001' },
      role: 'tool',
      tool_call_id: 'call_1',
      topicId,
    });

    expect(created.content).toBe('hello');
    expect(created.reasoning).toEqual({ content: 'r1' });
    expect(created.metadata).toEqual({ tag: 'm1' });
    expect(created.error).toEqual({ message: 'baderr', type: 'UnknownChatFetchError' });
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.createdAt.getTime()).toBe(createdAt);

    const plugin = await readPlugin(created.id);
    expect(plugin.apiName).toBe('runCmd');
    expect(plugin.identifier).toBe('toolId');
    expect(plugin.arguments).toBe('{"a":"xy"}');
    expect(plugin.toolCallId).toBe('call_1');
    expect(plugin.intervention).toEqual({ rejectedReason: 'badinput', status: 'rejected' });
  });

  it('sanitizes rows on MessageModel.batchCreate while preserving Date timestamps', async () => {
    const ts = new Date('2026-06-02T00:00:00.000Z');
    await messageModel.batchCreate([
      {
        content: 'batch\u0000content',
        createdAt: ts,
        id: 'batch-1',
        metadata: { k: 'v\u00001' },
        reasoning: { content: 'batch\u0000reasoning' },
        role: 'assistant',
        topicId,
        updatedAt: ts,
        userId,
      } as any,
    ]);

    const row = await readMessage('batch-1');
    expect(row.content).toBe('batchcontent');
    expect(row.reasoning).toEqual({ content: 'batchreasoning' });
    expect(row.metadata).toEqual({ k: 'v1' });
    expect(row.createdAt.getTime()).toBe(ts.getTime());
  });

  it('sanitizes tool metadata, tool arguments, plugin state/updates, and translation', async () => {
    await serverDB.insert(messages).values([
      {
        content: '',
        id: 'asst-parent',
        role: 'assistant',
        tools: [
          {
            apiName: 'exec',
            arguments: '{}',
            id: 'call-args-1',
            identifier: 'shell',
            type: 'default',
          },
        ],
        topicId,
        userId,
      },
      {
        content: '',
        id: 'tool-child',
        parentId: 'asst-parent',
        role: 'tool',
        topicId,
        userId,
      },
    ]);
    await serverDB.insert(messagePlugins).values({
      apiName: 'exec',
      arguments: '{}',
      id: 'tool-child',
      identifier: 'shell',
      toolCallId: 'call-args-1',
      type: 'default',
      userId,
    });

    const toolRes = await messageModel.updateToolMessage('tool-child', {
      content: 'out\u0000put',
      metadata: { source: 'dev\u0000ice' },
    });
    expect(toolRes.success).toBe(true);
    expect((await readMessage('tool-child')).metadata).toEqual({ source: 'device' });

    const argsRes = await messageModel.updateToolArguments('call-args-1', '{"cmd":"ls\u0000"}');
    expect(argsRes).toEqual({ success: true });
    expect((await readPlugin('tool-child')).arguments).toBe('{"cmd":"ls"}');
    expect(((await readMessage('asst-parent')).tools as any)[0].arguments).toBe('{"cmd":"ls"}');

    await messageModel.updatePluginState('tool-child', { output: 'st\u0000ate' });
    expect((await readPlugin('tool-child')).state).toEqual({ output: 'state' });

    await messageModel.updateMessagePlugin('tool-child', {
      arguments: '{"k":"v\u00002"}',
      intervention: { rejectedReason: 'why\u0000not', status: 'rejected' } as any,
    });
    expect((await readPlugin('tool-child')).arguments).toBe('{"k":"v2"}');
    expect((await readPlugin('tool-child')).intervention).toEqual({
      rejectedReason: 'whynot',
      status: 'rejected',
    });

    await messageModel.updateTranslate('asst-parent', {
      content: '译\u0000文',
      from: 'en',
      to: 'zh-CN',
    });
    const [translated] = await serverDB
      .select()
      .from(messageTranslates)
      .where(eq(messageTranslates.id, 'asst-parent'));
    expect(translated.content).toBe('译文');
  });

  it('sanitizes plugin error and state on updateMessagePlugin and keeps a partial translate update tidy', async () => {
    await serverDB.insert(messages).values([
      {
        content: 'to translate',
        id: 'asst-translate-partial',
        role: 'assistant',
        topicId,
        userId,
      },
      {
        content: '',
        id: 'tool-error-state',
        role: 'tool',
        topicId,
        userId,
      },
    ]);
    await serverDB.insert(messagePlugins).values({
      apiName: 'exec',
      arguments: '{}',
      id: 'tool-error-state',
      identifier: 'shell',
      toolCallId: 'call-error-state-1',
      type: 'default',
      userId,
    });

    await messageModel.updateMessagePlugin('tool-error-state', {
      error: { message: 'boom\u0000now', type: 'UnknownChatFetchError' } as any,
      state: { output: 'st\u0000ate' },
    });

    const plugin = await readPlugin('tool-error-state');
    expect(plugin.error).toEqual({ message: 'boomnow', type: 'UnknownChatFetchError' });
    expect(plugin.state).toEqual({ output: 'state' });

    await messageModel.updateTranslate('asst-translate-partial', {
      content: '译文',
      from: 'en',
      to: 'zh-CN',
    });
    // A follow-up that leaves `content` out must not wipe the stored translation.
    await messageModel.updateTranslate('asst-translate-partial', { from: 'en', to: 'ja' });
    const [translated] = await serverDB
      .select()
      .from(messageTranslates)
      .where(eq(messageTranslates.id, 'asst-translate-partial'));
    expect(translated.content).toBe('译文');
    expect(translated.to).toBe('ja');
  });
});
