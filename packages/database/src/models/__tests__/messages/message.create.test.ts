import type { DBMessageItem } from '@lobechat/types';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MAX_TOOL_IDENTIFIER_LENGTH } from '@/utils/clampToolIdentifier';
import { uuid } from '@/utils/uuid';

import { getTestDB } from '../../../core/getTestDB';
import {
  chatGroups,
  chunks,
  embeddings,
  files,
  messagePlugins,
  messageQueries,
  messageQueryChunks,
  messages,
  messagesFiles,
  sessions,
  topics,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { turnMessageFields } from '../../../utils/turnMessageMetadata';
import { MessageModel } from '../../message';
import { codeEmbedding } from '../fixtures/embedding';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-create-test';
const otherUserId = 'message-create-test-other';
const messageModel = new MessageModel(serverDB, userId);
const embeddingsId = uuid();

beforeEach(async () => {
  // Clear tables before each test case
  await serverDB.transaction(async (trx) => {
    await trx.delete(users).where(eq(users.id, userId));
    await trx.delete(users).where(eq(users.id, otherUserId));
    await trx.insert(users).values([{ id: userId }, { id: otherUserId }]);

    await trx.insert(sessions).values([
      // { id: 'session1', userId },
      // { id: 'session2', userId },
      { id: '1', userId },
    ]);
    await trx.insert(files).values({
      id: 'f1',
      userId,
      url: 'abc',
      name: 'file-1',
      fileType: 'image/png',
      size: 1000,
    });

    await trx.insert(embeddings).values({
      id: embeddingsId,
      embeddings: codeEmbedding,
      userId,
    });
  });
});

afterEach(async () => {
  // Clear tables after each test case
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
});

describe('MessageModel Create Tests', () => {
  describe('createMessage', () => {
    it('accepts only the separate host receipt and preserves it through public edits', async () => {
      const forged = Object.fromEntries(turnMessageFields.map((field) => [field, 'fake']));
      const params = { role: 'user' as const, content: 'hello', metadata: forged };
      const user = await messageModel.create(params, 'receipt', undefined, ['a', 'b']);
      const receipt = { turnLink: { queuedEntryIds: ['a', 'b'] } };
      expect(user.metadata).toEqual(receipt);
      await messageModel.update(user.id, { metadata: { ...forged, collapsed: true } });
      await messageModel.updateMetadata(user.id, { ...forged, bar: 'ok' });
      const [saved] = await serverDB.select().from(messages).where(eq(messages.id, user.id));
      expect(saved.metadata).toEqual({ ...receipt, collapsed: true, bar: 'ok' });
      const untrusted = await messageModel.create(params);
      expect(untrusted.metadata).toEqual({});
    });

    it('should create a new message', async () => {
      // Call createMessage method
      await messageModel.create({ role: 'user', content: 'new message', sessionId: '1' });

      // Assert result
      const result = await serverDB.select().from(messages).where(eq(messages.userId, userId));
      expect(result).toHaveLength(1);
      expect(result[0].content).toBe('new message');
    });

    it('should create a message', async () => {
      const sessionId = 'session1';
      await serverDB.insert(sessions).values([{ id: sessionId, userId }]);

      const result = await messageModel.create({
        content: 'message 1',
        role: 'user',
        sessionId: 'session1',
      });

      expect(result.id).toBeDefined();
      expect(result.content).toBe('message 1');
      expect(result.role).toBe('user');
      expect(result.sessionId).toBe('session1');
      expect(result.userId).toBe(userId);
    });

    it('finds a message by client id within the current user scope', async () => {
      await Promise.all([
        messageModel.create(
          {
            clientId: 'shared-client-id',
            content: 'owned message',
            role: 'assistant',
          },
          'owned-message',
        ),
        new MessageModel(serverDB, otherUserId).create(
          {
            clientId: 'shared-client-id',
            content: 'other message',
            role: 'assistant',
          },
          'other-message',
        ),
      ]);

      await expect(messageModel.findByClientId('shared-client-id')).resolves.toMatchObject({
        content: 'owned message',
        id: 'owned-message',
      });
    });

    it('promotes metadata.usage into the dedicated usage column on create', async () => {
      const usage = { cost: 0.004, totalInputTokens: 70, totalOutputTokens: 30, totalTokens: 100 };
      const result = await messageModel.create({
        content: 'answer',
        metadata: { usage } as any,
        role: 'assistant',
        sessionId: '1',
      });

      expect(result.usage).toEqual(usage);
      expect((result.metadata as any).usage).toBeUndefined();
    });

    it('prefers a top-level usage over metadata.usage on create', async () => {
      const topLevel = { cost: 0.01, totalTokens: 200 };
      const result = await messageModel.create({
        content: 'answer',
        metadata: { usage: { cost: 0.004, totalTokens: 100 } } as any,
        role: 'assistant',
        sessionId: '1',
        usage: topLevel as any,
      });

      expect(result.usage).toEqual(topLevel);
      expect((result.metadata as any).usage).toBeUndefined();
    });

    it('should generate message ID automatically', async () => {
      // Call createMessage method
      await messageModel.create({
        role: 'user',
        content: 'new message',
        sessionId: '1',
      });

      // Assert result
      const result = await serverDB.select().from(messages).where(eq(messages.userId, userId));
      expect(result[0].id).toBeDefined();
      expect(result[0].id).toHaveLength(22);
    });

    it('should create a tool message and insert into messagePlugins table', async () => {
      // Call create method
      const result = await messageModel.create({
        content: 'message 1',
        role: 'tool',
        sessionId: '1',
        tool_call_id: 'tool1',
        plugin: {
          apiName: 'api1',
          arguments: 'arg1',
          identifier: 'plugin1',
          type: 'default',
        },
      });

      // Assert result
      expect(result.id).toBeDefined();
      expect(result.content).toBe('message 1');
      expect(result.role).toBe('tool');
      expect(result.sessionId).toBe('1');

      const pluginResult = await serverDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, result.id));
      expect(pluginResult).toHaveLength(1);
      expect(pluginResult[0].identifier).toBe('plugin1');
    });

    it('should persist pluginError when creating a failed tool message', async () => {
      // agent-runtime's createToolMessage passes the tool failure as pluginError
      // together with an empty content; dropping it leaves the model with an
      // `<empty_content>` tool result and no clue why the call failed.
      const result = await messageModel.create({
        content: undefined as unknown as string,
        plugin: {
          apiName: 'analyzeMedia',
          arguments: '{}',
          identifier: 'lobe-agent',
          type: 'builtin',
        },
        pluginError: {
          errorType: 'InsufficientBudgetForModel',
          kind: 'stop',
          message: 'budget exceeded',
        },
        role: 'tool',
        sessionId: '1',
        tool_call_id: 'call_budget',
      });

      const [row] = await serverDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, result.id));
      expect(row.error).toMatchObject({ errorType: 'InsufficientBudgetForModel' });
    });

    it('should clamp oversized plugin identifiers when creating a tool message', async () => {
      const oversizedApiName = `api-${'a'.repeat(40_000)}`;
      const oversizedIdentifier = `plugin-${'i'.repeat(40_000)}`;

      const result = await messageModel.create({
        content: 'tool result',
        plugin: {
          apiName: oversizedApiName,
          arguments: '{}',
          identifier: oversizedIdentifier,
          type: 'default',
        },
        role: 'tool',
        sessionId: '1',
        tool_call_id: 'oversized-tool-call',
      });

      const [plugin] = await serverDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, result.id));

      expect(plugin.apiName).toBe(oversizedApiName.slice(0, MAX_TOOL_IDENTIFIER_LENGTH));
      expect(plugin.identifier).toBe(oversizedIdentifier.slice(0, MAX_TOOL_IDENTIFIER_LENGTH));
    });

    it('should create tool message ', async () => {
      // Call create method
      const state = {
        query: 'Composio',
        answers: [],
        results: [
          {
            url: 'https://www.composio.dev/',
            score: 16,
            title: 'Composio - Connect 90+ tools to your AI agents',
            engine: 'bing',
            content:
              'Faster DevelopmentHigher ReliabilityBetter Integrations. Get Started Now. Our platform lets you ditch the specs and seamlessly integrate any tool you need in less than 5 mins.',
            engines: ['bing', 'qwant', 'brave', 'duckduckgo'],
            category: 'general',
            template: 'default.html',
            positions: [1, 1, 1, 1],
            thumbnail: '',
            parsed_url: ['https', 'www.composio.dev', '/', '', '', ''],
            publishedDate: null,
          },
          {
            url: 'https://www.composio.co/',
            score: 10.75,
            title: 'Composio',
            engine: 'bing',
            content:
              'Composio was created to help streamline the entire book creation process! Writing. Take time out to write / Make a schedule to write consistently. We have writing software that optimizes your books for printing or ebook format. Figure out what you want to write. Collaborate and write with others. Professional editing is a necessity.',
            engines: ['qwant', 'duckduckgo', 'google', 'bing', 'brave'],
            category: 'general',
            template: 'default.html',
            positions: [5, 2, 1, 5, 4],
            thumbnail: null,
            parsed_url: ['https', 'www.composio.co', '/', '', '', ''],
            publishedDate: null,
          },
        ],
        unresponsive_engines: [],
      };
      const result = await messageModel.create({
        content: '[{}]',
        plugin: {
          apiName: 'searchWithSearXNG',
          arguments: '{\n  "query": "Composio"\n}',
          identifier: 'lobe-web-browsing',
          type: 'builtin',
        },
        pluginState: state,
        role: 'tool',
        tool_call_id: 'tool_call_ymxXC2J0',
        sessionId: '1',
      });

      // Assert result
      expect(result.id).toBeDefined();
      expect(result.content).toBe('[{}]');
      expect(result.role).toBe('tool');
      expect(result.sessionId).toBe('1');

      const pluginResult = await serverDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, result.id));
      expect(pluginResult).toHaveLength(1);
      expect(pluginResult[0].identifier).toBe('lobe-web-browsing');
      expect(pluginResult[0].state!).toMatchObject(state);
    });

    it('should handle tool message with null bytes (\\u0000) in plugin state/arguments', async () => {
      // Regression: PostgreSQL rejects \u0000 in text/jsonb columns.
      // This reproduces a real crash from web search tool returning corrupted Unicode,
      // e.g. "montée" encoded as "mont\u0000e9e" instead of "mont\u00e9e".
      const stateWithNullByte = {
        query: 'Auxerre mont\u0000e Ligue 1',
        results: [
          {
            content: 'Some result with null\u0000byte',
            url: 'https://example.com',
          },
        ],
      };

      const argsWithNullByte = `{"query":"Auxerre mont\u0000e9e 2022"}`;

      await expect(
        messageModel.create({
          content: 'tool result',
          plugin: {
            apiName: 'search',
            arguments: argsWithNullByte,
            identifier: 'lobe-web-browsing',
            type: 'builtin',
          },
          pluginState: stateWithNullByte,
          role: 'tool',
          tool_call_id: 'call_null_byte_test',
          sessionId: '1',
        }),
      ).resolves.toBeDefined();

      // Verify the data was stored and null bytes were handled
      const pluginResult = await serverDB
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.toolCallId, 'call_null_byte_test'));
      expect(pluginResult).toHaveLength(1);
      expect(pluginResult[0].identifier).toBe('lobe-web-browsing');
      // The stored data should not contain null bytes
      expect(JSON.stringify(pluginResult[0].state)).not.toContain('\u0000');
      expect(pluginResult[0].arguments).not.toContain('\u0000');
    });

    it('stores a message whose editor state holds a NUL, when it is sent and when it is edited', async () => {
      const editorData = { root: { text: 'pasted\u0000 bytes' } };
      const { id } = await messageModel.create({
        content: 'pasted',
        editorData,
        reasoning: { content: 'a\u0000b' },
        role: 'user',
        sessionId: '1',
      });
      const read = async () =>
        (await serverDB.select().from(messages).where(eq(messages.id, id)))[0];
      expect(await read()).toMatchObject({
        editorData: { root: { text: 'pasted bytes' } },
        reasoning: { content: 'ab' },
      });

      const updated = await messageModel.update(id, {
        content: 'edited\u0000',
        editorData: { root: { text: 'edited\u0000' } },
        metadata: { note: 'x\u0000' } as any,
      });
      expect(updated).toEqual({ success: true });
      expect(await read()).toMatchObject({
        content: 'edited',
        editorData: { root: { text: 'edited' } },
        metadata: { note: 'x' },
      });
    });

    it('does not turn a field name that holds a NUL into the field it resembles', async () => {
      await serverDB.insert(topics).values([
        { id: 'tpc-own', userId },
        { id: 'tpc-other', userId },
      ]);
      // Callers check `topicId` and take server-owned metadata out before they get here.
      const disguised = {
        'agentSende\u000072': { agentId: 'agt_x' },
        'agentSender\u0000': { agentId: 'agt_x' },
        'note': { 'inner\u0000': 1, 'text': 'x\u0000' },
      };
      const { id } = await messageModel.create({
        content: 'hi',
        metadata: disguised,
        role: 'user',
        topicId: 'tpc-own',
        ['topicId\u0000']: 'tpc-other',
      } as any);
      const read = async () =>
        (await serverDB.select().from(messages).where(eq(messages.id, id)))[0];
      expect(await read()).toMatchObject({ topicId: 'tpc-own' });
      expect((await read()).metadata).toEqual({ note: { text: 'x' } });

      await messageModel.update(id, {
        content: 'edited',
        metadata: disguised,
        ['topicId\u0000']: 'tpc-other',
      } as any);
      expect(await read()).toMatchObject({ content: 'edited', topicId: 'tpc-own' });
      expect((await read()).metadata).toEqual({ note: { text: 'x' } });
    });

    it('refuses an id that holds a NUL instead of using the id it resembles', async () => {
      await serverDB.insert(topics).values({ id: 'tpc-other', userId });
      await expect(
        messageModel.create({ content: 'hi', role: 'user', topicId: 'tpc-other\u0000' } as any),
      ).rejects.toThrow();
      expect(
        await serverDB.select().from(messages).where(eq(messages.topicId, 'tpc-other')),
      ).toEqual([]);
    });

    it('should create user and assistant messages with one topic touch', async () => {
      await serverDB.insert(topics).values({
        id: 'topic-pair',
        sessionId: '1',
        title: 'Topic pair',
        userId,
      });

      const timingEvents: string[] = [];
      const result = await messageModel.createUserAndAssistantMessages(
        {
          assistantMessage: {
            content: '',
            model: 'gpt-4o',
            provider: 'openai',
            role: 'assistant',
            sessionId: '1',
            topicId: 'topic-pair',
          },
          userMessage: {
            content: 'hello',
            files: ['f1'],
            role: 'user',
            sessionId: '1',
            topicId: 'topic-pair',
          },
        },
        {
          timing: {
            log: (event) => timingEvents.push(event),
          },
        },
      );

      expect(result.userMessage.id).toBeDefined();
      expect(result.assistantMessage.id).toBeDefined();
      expect(result.assistantMessage.parentId).toBe(result.userMessage.id);
      expect(result.userMessage.createdAt.getTime()).toBeLessThan(
        result.assistantMessage.createdAt.getTime(),
      );

      const dbMessages = await serverDB
        .select()
        .from(messages)
        .where(eq(messages.userId, userId))
        .orderBy(asc(messages.createdAt));

      expect(dbMessages.map((message) => message.id)).toEqual([
        result.userMessage.id,
        result.assistantMessage.id,
      ]);

      const messageFiles = await serverDB
        .select()
        .from(messagesFiles)
        .where(eq(messagesFiles.messageId, result.userMessage.id));

      expect(messageFiles).toHaveLength(1);
      expect(
        timingEvents.filter(
          (event) => event === 'db.message.createUserAndAssistant.messages.insert:start',
        ),
      ).toHaveLength(1);
      expect(timingEvents.some((event) => event.includes('topic.touchUpdatedAt'))).toBe(false);
    });

    it('should honour caller-supplied ids for the pair', async () => {
      await serverDB.insert(topics).values({
        id: 'topic-client-ids',
        sessionId: '1',
        title: 'Client ids',
        userId,
      });

      // The client renders the optimistic pair under these ids before the row
      // exists; honouring them verbatim is what removes the placeholder → real
      // id swap from the send flow.
      const userMessageId = 'msg_clientUser01';
      const assistantMessageId = 'msg_clientAsst01';

      const result = await messageModel.createUserAndAssistantMessages(
        {
          assistantMessage: {
            content: '',
            role: 'assistant',
            sessionId: '1',
            topicId: 'topic-client-ids',
          },
          userMessage: {
            content: 'hello',
            role: 'user',
            sessionId: '1',
            topicId: 'topic-client-ids',
          },
        },
        { ids: { assistantMessageId, userMessageId } },
      );

      expect(result.userMessage.id).toBe(userMessageId);
      expect(result.assistantMessage.id).toBe(assistantMessageId);
      // The pair must still be linked, now through the supplied user id.
      expect(result.assistantMessage.parentId).toBe(userMessageId);

      const stored = await serverDB
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.topicId, 'topic-client-ids'))
        .orderBy(asc(messages.createdAt));

      expect(stored.map((row) => row.id)).toEqual([userMessageId, assistantMessageId]);
    });

    it('should mint ids when the caller supplies none', async () => {
      await serverDB.insert(topics).values({
        id: 'topic-server-ids',
        sessionId: '1',
        title: 'Server ids',
        userId,
      });

      // Back-compat: a client that predates client-minted ids sends none, and
      // the model keeps generating them.
      const result = await messageModel.createUserAndAssistantMessages({
        assistantMessage: {
          content: '',
          role: 'assistant',
          sessionId: '1',
          topicId: 'topic-server-ids',
        },
        userMessage: {
          content: 'hello',
          role: 'user',
          sessionId: '1',
          topicId: 'topic-server-ids',
        },
      });

      expect(result.userMessage.id).toMatch(/^msg_/);
      expect(result.assistantMessage.id).toMatch(/^msg_/);
      expect(result.assistantMessage.parentId).toBe(result.userMessage.id);
    });

    it('should not touch topic updatedAt when creating a pair for an existing topic', async () => {
      await serverDB.insert(topics).values({
        id: 'topic-pair-no-touch',
        sessionId: '1',
        title: 'Topic pair no touch',
        updatedAt: new Date('2024-01-01T00:00:00Z'),
        userId,
      });

      const timingEvents: string[] = [];
      const result = await messageModel.createUserAndAssistantMessages(
        {
          assistantMessage: {
            content: '',
            model: 'gpt-4o',
            provider: 'openai',
            role: 'assistant',
            sessionId: '1',
            topicId: 'topic-pair-no-touch',
          },
          userMessage: {
            content: 'hello',
            role: 'user',
            sessionId: '1',
            topicId: 'topic-pair-no-touch',
          },
        },
        {
          timing: {
            log: (event) => timingEvents.push(event),
          },
        },
      );
      const topic = await serverDB.query.topics.findFirst({
        where: (table, { eq }) => eq(table.id, 'topic-pair-no-touch'),
      });

      expect(result.userMessage.id).toBeDefined();
      expect(result.assistantMessage.parentId).toBe(result.userMessage.id);
      expect(
        timingEvents.filter(
          (event) => event === 'db.message.createUserAndAssistant.messages.insert:start',
        ),
      ).toHaveLength(1);
      expect(timingEvents.some((event) => event.includes('topic.touchUpdatedAt'))).toBe(false);
      expect(topic?.updatedAt.toISOString()).toBe('2024-01-01T00:00:00.000Z');
    });

    describe('create with advanced parameters', () => {
      it('should create a message with custom ID', async () => {
        const customId = 'custom-msg-id';

        const result = await messageModel.create(
          {
            role: 'user',
            content: 'message with custom ID',
            sessionId: '1',
          },
          customId,
        );

        expect(result.id).toBe(customId);

        // Verify database records
        const dbResult = await serverDB.select().from(messages).where(eq(messages.id, customId));
        expect(dbResult).toHaveLength(1);
        expect(dbResult[0].id).toBe(customId);
      });

      it('should create a message with file chunks and RAG query ID', async () => {
        // Create test data following proper order: message -> query -> message with chunks
        const chunkId1 = uuid();
        const chunkId2 = uuid();
        const firstMessageId = uuid();
        const secondMessageId = uuid();

        // 1. Create chunks first
        await serverDB.insert(chunks).values([
          { id: chunkId1, text: 'chunk text 1', userId },
          { id: chunkId2, text: 'chunk text 2', userId },
        ]);

        // 2. Create first message (required for messageQuery FK)
        await serverDB.insert(messages).values({
          id: firstMessageId,
          userId,
          role: 'user',
          content: 'user query',
          sessionId: '1',
        });

        // 3. Create message query linked to first message
        const messageQuery = await messageModel.createMessageQuery({
          messageId: firstMessageId,
          rewriteQuery: 'test query',
          userQuery: 'original query',
          embeddingsId,
        });

        // 4. Create second message with file chunks referencing the query
        const result = await messageModel.create(
          {
            role: 'assistant',
            content: 'message with file chunks',
            fileChunks: [
              { id: chunkId1, similarity: 0.95 },
              { id: chunkId2, similarity: 0.85 },
            ],
            ragQueryId: messageQuery.id,
            sessionId: '1',
          },
          secondMessageId,
        );

        // Verify message created successfully
        expect(result.id).toBe(secondMessageId);

        // Verify message query chunk associations created successfully
        const queryChunks = await serverDB
          .select()
          .from(messageQueryChunks)
          .where(eq(messageQueryChunks.messageId, result.id));

        expect(queryChunks).toHaveLength(2);
        expect(queryChunks[0].chunkId).toBe(chunkId1);
        expect(queryChunks[0].queryId).toBe(messageQuery.id);
        expect(queryChunks[0].similarity).toBe('0.95000');
        expect(queryChunks[1].chunkId).toBe(chunkId2);
        expect(queryChunks[1].similarity).toBe('0.85000');
      });

      it('should create a message with files', async () => {
        // Create test data
        await serverDB.insert(files).values([
          {
            id: 'file1',
            name: 'file1.txt',
            fileType: 'text/plain',
            size: 100,
            url: 'url1',
            userId,
          },
          {
            id: 'file2',
            name: 'file2.jpg',
            fileType: 'image/jpeg',
            size: 200,
            url: 'url2',
            userId,
          },
        ]);

        // Call create method
        const result = await messageModel.create({
          role: 'user',
          content: 'message with files',
          files: ['file1', 'file2'],
          sessionId: '1',
        });

        // Verify message created successfully
        expect(result.id).toBeDefined();

        // Verify message file associations created successfully
        const messageFiles = await serverDB
          .select()
          .from(messagesFiles)
          .where(eq(messagesFiles.messageId, result.id));

        expect(messageFiles).toHaveLength(2);
        expect(messageFiles[0].fileId).toBe('file1');
        expect(messageFiles[1].fileId).toBe('file2');
      });

      it('should create a message with custom timestamps', async () => {
        const customCreatedAt = '2022-05-15T10:30:00Z';
        const customUpdatedAt = '2022-05-16T11:45:00Z';

        const result = await messageModel.create({
          role: 'user',
          content: 'message with custom timestamps',
          createdAt: customCreatedAt as any,
          updatedAt: customUpdatedAt as any,
          sessionId: '1',
        });

        // Verify database records
        const dbResult = await serverDB.select().from(messages).where(eq(messages.id, result.id));

        // Date comparison needs to consider timezone and formatting, so use toISOString for comparison
        expect(new Date(dbResult[0].createdAt!).toISOString()).toBe(
          new Date(customCreatedAt).toISOString(),
        );
        expect(new Date(dbResult[0].updatedAt!).toISOString()).toBe(
          new Date(customUpdatedAt).toISOString(),
        );
      });
    });
  });

  describe('batchCreateMessages', () => {
    it('should batch create messages', async () => {
      // Prepare test data
      const newMessages = [
        { id: '1', role: 'user', content: 'message 1' },
        { id: '2', role: 'assistant', content: 'message 2' },
      ] as DBMessageItem[];

      // Call batchCreateMessages method
      await messageModel.batchCreate(newMessages);

      // Assert result
      const result = await serverDB.select().from(messages).where(eq(messages.userId, userId));
      expect(result).toHaveLength(2);
      expect(result[0].content).toBe('message 1');
      expect(result[1].content).toBe('message 2');
    });

    it('should handle messages with and without groupId', async () => {
      await serverDB.insert(sessions).values({ id: 'session1', userId });
      await serverDB.insert(chatGroups).values({ id: 'group1', userId, title: 'Group 1' });

      // Message without groupId - should keep sessionId
      const msgWithoutGroup = await messageModel.create({
        role: 'user',
        content: 'message without group',
        sessionId: 'session1',
      });

      // Message with groupId - sessionId should be set to null
      const msgWithGroup = await messageModel.create({
        role: 'user',
        content: 'message with group',
        sessionId: 'session1',
        groupId: 'group1',
      });

      // Verify from database
      const dbMsgWithoutGroup = await serverDB.query.messages.findFirst({
        where: eq(messages.id, msgWithoutGroup.id),
      });
      const dbMsgWithGroup = await serverDB.query.messages.findFirst({
        where: eq(messages.id, msgWithGroup.id),
      });

      expect(dbMsgWithoutGroup?.sessionId).toBe('session1');
      expect(dbMsgWithoutGroup?.groupId).toBeNull();

      expect(dbMsgWithGroup?.sessionId).toBeNull();
      expect(dbMsgWithGroup?.groupId).toBe('group1');
    });
  });

  describe('createMessageQuery', () => {
    it('should create a new message query', async () => {
      // Create test data
      await serverDB.insert(messages).values({
        id: 'msg1',
        userId,
        role: 'user',
        content: 'test message',
      });

      // Call createMessageQuery method
      const result = await messageModel.createMessageQuery({
        messageId: 'msg1',
        userQuery: 'original query',
        rewriteQuery: 'rewritten query',
        embeddingsId,
      });

      // Assert result
      expect(result).toBeDefined();
      expect(result.id).toBeDefined();
      expect(result.messageId).toBe('msg1');
      expect(result.userQuery).toBe('original query');
      expect(result.rewriteQuery).toBe('rewritten query');
      expect(result.userId).toBe(userId);

      // Verify records in the database
      const dbResult = await serverDB
        .select()
        .from(messageQueries)
        .where(eq(messageQueries.id, result.id));

      expect(dbResult).toHaveLength(1);
      expect(dbResult[0].messageId).toBe('msg1');
      expect(dbResult[0].userQuery).toBe('original query');
      expect(dbResult[0].rewriteQuery).toBe('rewritten query');
    });

    it('should create a message query with embeddings ID', async () => {
      // Create test data
      await serverDB.insert(messages).values({
        id: 'msg2',
        userId,
        role: 'user',
        content: 'test message',
      });

      // Call createMessageQuery method
      const result = await messageModel.createMessageQuery({
        messageId: 'msg2',
        userQuery: 'test query',
        rewriteQuery: 'test rewritten query',
        embeddingsId,
      });

      // Assert result
      expect(result).toBeDefined();
      expect(result.embeddingsId).toBe(embeddingsId);

      // Verify records in the database
      const dbResult = await serverDB
        .select()
        .from(messageQueries)
        .where(eq(messageQueries.id, result.id));

      expect(dbResult[0].embeddingsId).toBe(embeddingsId);
    });

    it('should generate a unique ID for each message query', async () => {
      // Create test data
      await serverDB.insert(messages).values({
        id: 'msg3',
        userId,
        role: 'user',
        content: 'test message',
      });

      // Create two message queries consecutively
      const result1 = await messageModel.createMessageQuery({
        messageId: 'msg3',
        userQuery: 'query 1',
        rewriteQuery: 'rewritten query 1',
        embeddingsId,
      });

      const result2 = await messageModel.createMessageQuery({
        messageId: 'msg3',
        userQuery: 'query 2',
        rewriteQuery: 'rewritten query 2',
        embeddingsId,
      });

      // Assert result
      expect(result1.id).not.toBe(result2.id);
    });
  });

  describe('updateMessageRAG', () => {
    it('should insert message query chunks for RAG', async () => {
      // prepare message and query
      const messageId = 'rag-msg-1';
      const queryId = uuid();
      const chunk1 = uuid();
      const chunk2 = uuid();

      await serverDB.transaction(async (trx) => {
        await trx.insert(messages).values({ id: messageId, role: 'user', userId, content: 'c' });
        await trx.insert(chunks).values([
          { id: chunk1, text: 'a' },
          { id: chunk2, text: 'b' },
        ]);
        await trx
          .insert(messageQueries)
          .values({ id: queryId, messageId, userId, userQuery: 'q', rewriteQuery: 'rq' });
      });

      await messageModel.updateMessageRAG(messageId, {
        ragQueryId: queryId,
        fileChunks: [
          { id: chunk1, similarity: 0.9 },
          { id: chunk2, similarity: 0.8 },
        ],
      });

      const rows = await serverDB
        .select()
        .from(messageQueryChunks)
        .where(eq(messageQueryChunks.messageId, messageId));

      expect(rows).toHaveLength(2);
      const s1 = rows.find((r) => r.chunkId === chunk1)!;
      const s2 = rows.find((r) => r.chunkId === chunk2)!;
      expect(s1.queryId).toBe(queryId);
      expect(s1.similarity).toBe('0.90000');
      expect(s2.similarity).toBe('0.80000');
    });
  });
});
