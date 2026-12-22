import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as InlineImagesModule from '@/server/services/file/inlineImages';

import {
  canSteerHeteroRun,
  consumeHeteroSteer,
  releaseHeteroSteers,
  renewHeteroSteers,
  returnHeteroSteer,
  takeHeteroSteer,
} from './hetero';
import type { QueuedFollowUp } from './index';

const mocks = vi.hoisted(() => ({
  assertCanUseAgentRunConversation: vi.fn(),
  assertCanUseWorkspaceAgent: vi.fn(),
  boundOperations: vi.fn(),
  create: vi.fn(),
  deliveries: new Map<string, string>(),
  drain: vi.fn(),
  findById: vi.fn(),
  isRunAlive: vi.fn(),
  mergeMetadata: vi.fn(),
  queryByIds: vi.fn(),
  renew: vi.fn(),
  resolveAttachmentMetadata: vi.fn(),
  resolveInlineImages: vi.fn(),
  settle: vi.fn(),
}));

vi.mock('@/server/services/file/inlineImages', async (importOriginal) => ({
  ...(await importOriginal<typeof InlineImagesModule>()),
  resolveInlineImages: mocks.resolveInlineImages,
}));

vi.mock('@/server/services/file/resolveAttachments', () => ({
  resolveAttachmentMetadata: mocks.resolveAttachmentMetadata,
}));

vi.mock('../composerRun', () => ({ startComposerRun: vi.fn() }));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    steerQueue: {
      boundOperations: mocks.boundOperations,
      drain: mocks.drain,
      listHeteroDeliveries: vi.fn(async () =>
        Object.fromEntries([...mocks.deliveries].map(([id, raw]) => [id, JSON.parse(raw)])),
      ),
      putHeteroDelivery: vi.fn(async (_op: string, id: string, value: unknown) => {
        mocks.deliveries.set(id, JSON.stringify(value));
      }),
      removeHeteroDelivery: vi.fn(async (_op: string, id: string) => {
        mocks.deliveries.delete(id);
      }),
      renew: mocks.renew,
      settle: mocks.settle,
    },
  },
}));
vi.mock('./liveRuns', () => ({ isRunAlive: mocks.isRunAlive }));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { mergeMetadata: mocks.mergeMetadata };
  }),
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return { create: mocks.create, findById: mocks.findById };
  }),
}));
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn().mockImplementation(function () {
    return {
      getUserSettings: vi.fn().mockResolvedValue({ general: { timezone: 'Asia/Shanghai' } }),
    };
  }),
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: mocks.assertCanUseWorkspaceAgent,
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: mocks.assertCanUseAgentRunConversation,
}));

const followUp = (
  id: string,
  createdAt: number,
  request: Partial<QueuedFollowUp['request']> = {},
) =>
  ({
    createdAt,
    id,
    request: {
      agentId: 'agt-1',
      appContext: { topicId: 'tpc-1' },
      clientIds: { userMessageId: `msg-${id}` },
      prompt: `prompt ${id}`,
      ...request,
    },
    userId: 'user-1',
  }) as QueuedFollowUp;

const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };
const ctx = { db: {} as any, userId: 'user-1', workspaceId: 'ws-1' };
const take = () => takeHeteroSteer(ctx, { agentId: 'agt-1', operationId: 'op-1', scope });
const messageModel = {
  create: mocks.create,
  findById: mocks.findById,
  queryByIds: mocks.queryByIds,
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deliveries.clear();
  mocks.boundOperations.mockResolvedValue({ operationIds: ['op-1'], total: 1 });
  mocks.drain.mockResolvedValue([]);
  mocks.findById.mockResolvedValue(undefined);
  mocks.isRunAlive.mockResolvedValue(true);
  mocks.mergeMetadata.mockResolvedValue(true);
  mocks.queryByIds.mockResolvedValue([]);
  mocks.settle.mockResolvedValue(undefined);
  mocks.renew.mockResolvedValue(true);
  mocks.resolveAttachmentMetadata.mockResolvedValue([]);
  mocks.resolveInlineImages.mockResolvedValue([]);
});

describe('canSteerHeteroRun', () => {
  it('takes plain text for the running agent', () => {
    expect(canSteerHeteroRun(followUp('a', 1), 'agt-1')).toBe(true);
  });

  it.each([
    ['an attachment', { fileIds: ['f1'] }],
    ['a selected tool', { selectedToolIds: ['t1'] }],
    ['an @-mention', { mentionedAgents: [{ id: 'a2', name: 'B' }] }],
    ['another agent', { agentId: 'agt-2' }],
    ['no text', { prompt: ' ' }],
  ])('leaves a follow-up with %s to the next turn', (_label, request) => {
    expect(canSteerHeteroRun(followUp('a', 1, request), 'agt-1')).toBe(false);
  });
});

describe('takeHeteroSteer', () => {
  describe('merging', () => {
    const steer = take;

    it('merges every leading follow-up that can join into one message', async () => {
      mocks.drain.mockResolvedValue([
        followUp('b', 2),
        followUp('a', 1),
        followUp('c', 3, { fileIds: ['f1'] }),
        followUp('d', 4),
      ]);

      const message = await steer();

      expect(message).toMatchObject({ content: 'prompt a\n\nprompt b' });
      // Read at the next tool boundary: a steer never cuts a running tool short.
      expect(message).not.toHaveProperty('priority');
      // A merged batch gets an id of its own, derived from its entries.
      expect(message?.messageId).toMatch(/^msg_[\da-f]{24}$/);
      // The attachment waits for a turn of its own, and `d` stays behind it.
      expect(mocks.settle.mock.calls[0][2]).toEqual(['c', 'd']);
      const delivery = JSON.parse(mocks.deliveries.get(message!.messageId)!);
      expect(delivery.entryIds).toEqual(['a', 'b']);
    });

    it('stops at a follow-up sent to queue (Cmd/Ctrl+Enter); it and the rest wait for the run end', async () => {
      mocks.drain.mockResolvedValue([
        followUp('a', 1),
        { ...followUp('b', 2), followUpMode: 'queue' as const },
        followUp('c', 3),
      ]);

      const message = await steer();

      expect(message).toMatchObject({ content: 'prompt a' });
      expect(mocks.settle.mock.calls[0][2]).toEqual(['b', 'c']);
    });

    it('steers a follow-up sent to steer while the setting is Queue', async () => {
      mocks.drain.mockResolvedValue([
        { ...followUp('a', 1), followUpMode: 'steer' as const },
        followUp('b', 2),
      ]);

      const message = await takeHeteroSteer(ctx, {
        agentId: 'agt-1',
        operationId: 'op-1',
        resolveMode: async (mode) => (mode === 'setting' ? 'queue' : mode),
        scope,
      });

      expect(message).toMatchObject({ content: 'prompt a' });
      expect(mocks.settle.mock.calls[0][2]).toEqual(['b']);
    });

    it('sends a single follow-up as it is', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1)]);

      await expect(steer()).resolves.toEqual({
        content: 'prompt a',
        messageId: 'msg-a',
      });
      expect(mocks.mergeMetadata).not.toHaveBeenCalled();
    });

    it('clears requesterAuthored before delivering an agent-authored steer', async () => {
      const writer = { agentId: 'agt-writer', hop: 1, topicId: 'tpc-writer' };
      mocks.drain.mockResolvedValue([{ ...followUp('a', 1), agentSender: writer }]);

      await expect(steer()).resolves.toEqual({
        content: 'prompt a',
        messageId: 'msg-a',
      });
      expect(mocks.mergeMetadata).toHaveBeenCalledWith('op-1', {
        channelRun: { requesterAuthored: false },
      });
    });

    it('rebinds a merged delivery that lapsed back, instead of merging it again with newer ones', async () => {
      mocks.deliveries.set(
        'msg_ab',
        JSON.stringify({ drainId: 'old', entryId: 'a', entryIds: ['a', 'b'], scope }),
      );
      mocks.drain.mockResolvedValue([followUp('a', 1), followUp('b', 2), followUp('c', 3)]);

      await expect(steer()).resolves.toBeUndefined();

      // The session already has A+B; only C goes back, for the next join.
      const [, drainId, returned] = mocks.settle.mock.calls[0];
      expect(returned).toEqual(['c']);
      expect(JSON.parse(mocks.deliveries.get('msg_ab')!).drainId).toBe(drainId);
      expect(mocks.deliveries.size).toBe(1);
    });

    it('returns every merged follow-up when the session refuses the message', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1), followUp('b', 2)]);
      const message = await steer();
      mocks.settle.mockClear();

      await returnHeteroSteer('op-1', message!.messageId);

      expect(mocks.settle).toHaveBeenCalledWith(scope, expect.any(String), ['a', 'b']);
    });
  });

  it('leaves uploaded attachments queued for a producer that only opts into inline images', async () => {
    mocks.drain.mockResolvedValue([followUp('a', 1, { fileIds: ['f1'] }), followUp('b', 2)]);

    await expect(
      takeHeteroSteer(ctx, { acceptsImages: true, agentId: 'agt-1', operationId: 'op-1', scope }),
    ).resolves.toBeUndefined();

    expect(mocks.settle.mock.calls[0][2]).toEqual(['a', 'b']);
    expect(mocks.deliveries.size).toBe(0);
  });

  describe('uploaded image attachments', () => {
    const screenshot = {
      fileType: 'image/png',
      id: 'file_screen',
      name: 'screen.png',
      url: 'https://bucket.example.com/screen.png?sig=s',
    };
    const steer = () =>
      takeHeteroSteer(ctx, {
        acceptsImageAttachments: true,
        acceptsImages: true,
        agentId: 'agt-1',
        operationId: 'op-1',
        scope,
      });

    it('delivers an uploaded screenshot with the text and persists the attachment on replay', async () => {
      mocks.drain.mockResolvedValue([
        followUp('a', 1, { fileIds: [screenshot.id], prompt: 'add the department filter' }),
      ]);
      mocks.resolveAttachmentMetadata.mockResolvedValue([screenshot]);

      await expect(steer()).resolves.toEqual({
        content: 'add the department filter',
        imageList: [{ id: screenshot.id, url: screenshot.url }],
        messageId: 'msg-a',
        requiresImages: true,
      });

      const imageList = [{ alt: screenshot.name, id: screenshot.id, url: '/f/file_screen' }];
      mocks.queryByIds.mockResolvedValue([{ id: 'msg-a', imageList }]);
      await expect(
        consumeHeteroSteer(messageModel, {
          agentId: 'agt-1',
          messageId: 'msg-a',
          operationId: 'op-1',
          parentId: 'asst-1',
          topicId: 'tpc-1',
        }),
      ).resolves.toMatchObject({ id: 'msg-a', imageList });
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ files: [screenshot.id] }),
        'msg-a',
      );
    });

    it.each([
      ['an inaccessible file', [screenshot]],
      [
        'a PDF',
        [
          screenshot,
          { fileType: 'application/pdf', id: 'file_other', url: 'https://x/report.pdf' },
        ],
      ],
    ])('keeps a batch with %s and the messages behind it in order', async (_kind, files) => {
      mocks.drain.mockResolvedValue([
        followUp('a', 1),
        followUp('b', 2, { fileIds: [screenshot.id, 'file_other'] }),
        followUp('c', 3),
      ]);
      mocks.resolveAttachmentMetadata.mockResolvedValue(files);

      await expect(steer()).resolves.toEqual({ content: 'prompt a', messageId: 'msg-a' });
      expect(mocks.settle).toHaveBeenCalledWith(scope, expect.any(String), ['b', 'c']);
    });
  });

  describe('images pasted into the body', () => {
    const pasted = '![image.png](https://app.lobehub.com/f/file_1)\n\nCI 挂了';
    const image = { id: 'file_1', url: 'https://bucket.example.com/files/1.png?X-Amz-Signature=s' };

    it('hands them over with the text when the session takes images', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1, { prompt: pasted })]);
      mocks.resolveInlineImages.mockResolvedValue([image]);

      await expect(
        takeHeteroSteer(ctx, { acceptsImages: true, agentId: 'agt-1', operationId: 'op-1', scope }),
      ).resolves.toEqual({ content: pasted, imageList: [image], messageId: 'msg-a' });

      expect(mocks.resolveInlineImages).toHaveBeenCalledWith(ctx, pasted);
      expect(mocks.deliveries.has('msg-a')).toBe(true);
    });

    it('leaves the follow-up to a turn of its own when the session only takes text', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1, { prompt: pasted }), followUp('b', 2)]);
      mocks.resolveInlineImages.mockResolvedValue([image]);

      await expect(take()).resolves.toBeUndefined();

      expect(mocks.settle.mock.calls[0][2]).toEqual(['a', 'b']);
      expect(mocks.deliveries.size).toBe(0);
      // Asked again on every poll: decided without reading or signing files.
      expect(mocks.resolveInlineImages).not.toHaveBeenCalled();
    });

    it('steers as text when the links name no image of the user', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1, { prompt: pasted })]);

      await expect(
        takeHeteroSteer(ctx, { acceptsImages: true, agentId: 'agt-1', operationId: 'op-1', scope }),
      ).resolves.toEqual({ content: pasted, messageId: 'msg-a' });
    });

    it('reads no files for a follow-up that only quotes image syntax in code', async () => {
      const quoted = 'use `![a](/f/file_1)` in the README';
      mocks.drain.mockResolvedValue([followUp('a', 1, { prompt: quoted })]);

      await expect(take()).resolves.toEqual({ content: quoted, messageId: 'msg-a' });
      expect(mocks.resolveInlineImages).not.toHaveBeenCalled();
    });
  });

  it("holds the delivery with when it was sent, in the sender's timezone", async () => {
    mocks.drain.mockResolvedValue([followUp('a', Date.parse('2026-12-11T15:40:00Z'))]);

    await take();

    const [delivery] = [...mocks.deliveries.values()].map((raw) => JSON.parse(raw));
    expect(delivery.sentAt).toEqual({
      time: '2026-12-11T23:40:00+08:00',
      timezone: 'Asia/Shanghai',
    });
  });

  it('does not send a follow-up twice when its batch lapsed back', async () => {
    mocks.deliveries.set(
      'msg-a',
      JSON.stringify({ content: 'prompt a', drainId: 'old', entryId: 'a', scope }),
    );
    mocks.drain.mockResolvedValue([followUp('a', 1)]);

    await expect(take()).resolves.toBeUndefined();

    expect(JSON.parse(mocks.deliveries.get('msg-a')!).drainId).not.toBe('old');
  });

  it('acknowledges a follow-up whose message is already written', async () => {
    mocks.drain.mockResolvedValue([followUp('a', 1)]);
    mocks.findById.mockResolvedValue({ id: 'msg-a' });

    await expect(take()).resolves.toBeUndefined();

    expect(mocks.settle).toHaveBeenLastCalledWith(scope, expect.any(String));
    expect(mocks.deliveries.size).toBe(0);
  });
  // A poll of a killed producer can outlive it (the host does not cancel the
  // request), and take what the stop just returned. Nothing renews or returns
  // that hold, so every later send would queue behind it until its lease lapsed.
  describe('for a run that ended meanwhile', () => {
    beforeEach(() => {
      mocks.isRunAlive.mockResolvedValue(false);
    });

    it('gives the follow-up back instead of holding it', async () => {
      mocks.drain.mockResolvedValue([followUp('a', 1)]);

      await expect(take()).resolves.toBeUndefined();

      expect(mocks.isRunAlive).toHaveBeenCalledWith(ctx, 'user-1', 'op-1');
      const [, drainId] = mocks.settle.mock.calls[0];
      expect(mocks.settle).toHaveBeenLastCalledWith(scope, drainId, ['a']);
      expect(mocks.deliveries.size).toBe(0);
    });

    it('gives back a delivery that lapsed back instead of holding it again', async () => {
      mocks.deliveries.set(
        'msg-a',
        JSON.stringify({ content: 'prompt a', drainId: 'old', entryId: 'a', scope }),
      );
      mocks.drain.mockResolvedValue([followUp('a', 1)]);

      await expect(take()).resolves.toBeUndefined();

      expect(mocks.settle).toHaveBeenLastCalledWith(scope, expect.any(String), ['a']);
      expect(mocks.deliveries.size).toBe(0);
    });
  });
});

describe('renewHeteroSteers', () => {
  it('extends the lease of every message the session still holds', async () => {
    mocks.deliveries.set('msg-a', JSON.stringify({ drainId: 'd1', entryId: 'a', scope }));

    await renewHeteroSteers('op-1');

    expect(mocks.renew).toHaveBeenCalledWith(scope, 'd1');
  });
});

describe('returnHeteroSteer / releaseHeteroSteers', () => {
  it('puts a refused message back in the queue', async () => {
    mocks.deliveries.set('msg-a', JSON.stringify({ drainId: 'd1', entryId: 'a', scope }));

    await returnHeteroSteer('op-1', 'msg-a');

    expect(mocks.settle).toHaveBeenCalledWith(scope, 'd1', ['a']);
    expect(mocks.deliveries.size).toBe(0);
  });

  it('puts back every message a finished run never picked up', async () => {
    mocks.deliveries.set('msg-a', JSON.stringify({ drainId: 'd1', entryId: 'a', scope }));
    mocks.deliveries.set('msg-b', JSON.stringify({ drainId: 'd2', entryId: 'b', scope }));

    await releaseHeteroSteers('op-1');

    expect(mocks.settle).toHaveBeenCalledWith(scope, 'd1', ['a']);
    expect(mocks.settle).toHaveBeenCalledWith(scope, 'd2', ['b']);
  });
});

describe('consumeHeteroSteer', () => {
  const consume = (messageId = 'msg-a') =>
    consumeHeteroSteer(messageModel, {
      agentId: 'agt-1',
      messageId,
      operationId: 'op-1',
      parentId: 'asst-1',
      topicId: 'tpc-1',
    });

  it('requires a live delivery on the same branch and defers acknowledgement until a delegated commit', async () => {
    const input = {
      operationId: 'op_go_session',
      messageId: 'msg-a',
      parentId: 'prior',
      topicId: scope.topicId,
      delegated: true,
    };
    await expect(consumeHeteroSteer(messageModel, input)).resolves.toBeUndefined();
    mocks.deliveries.set(
      'msg-a',
      JSON.stringify({ content: 'from queue', drainId: 'd1', entryId: 'a', scope }),
    );
    await expect(
      consumeHeteroSteer(messageModel, { ...input, threadId: 'other' }),
    ).resolves.toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(await consumeHeteroSteer(messageModel, input)).toMatchObject({ content: 'from queue' });
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ steer: true }) }),
      'msg-a',
      undefined,
      ['a'],
    );
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.deliveries.size).toBe(1);
  });

  it('writes the picked-up message as a steer user message and acknowledges it', async () => {
    mocks.deliveries.set(
      'msg-a',
      JSON.stringify({ content: 'use pnpm', drainId: 'd1', entryId: 'a', scope }),
    );

    const message = await consume();

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'use pnpm',
        metadata: expect.objectContaining({ operationId: 'op-1', steer: true }),
        parentId: 'asst-1',
        role: 'user',
        topicId: 'tpc-1',
      }),
      'msg-a',
    );
    expect(mocks.settle).toHaveBeenCalledWith(scope, 'd1');
    expect(message).toMatchObject({ content: 'use pnpm', id: 'msg-a', parentId: 'asst-1' });
    expect(mocks.deliveries.size).toBe(0);
  });

  it('stamps the written message with the send time its delivery held', async () => {
    const sentAt = { time: '2026-12-11T23:40:00+08:00', timezone: 'Asia/Shanghai' };
    mocks.deliveries.set(
      'msg-a',
      JSON.stringify({ content: 'use pnpm', drainId: 'd1', entryId: 'a', scope, sentAt }),
    );

    await consume();

    expect(mocks.create.mock.calls[0][0].metadata.sentAt).toEqual(sentAt);
  });

  it('ignores a replay that is not a delivery (the run prompt)', async () => {
    await expect(consume('uuid-prompt')).resolves.toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('returns the written message with its attachments on a retried batch', async () => {
    const imageList = [{ alt: 'screen.png', id: 'file_screen', url: '/f/file_screen' }];
    const written = {
      content: 'see the screenshot',
      id: 'msg-a',
      imageList,
      metadata: { steer: true },
      parentId: 'asst-1',
      role: 'user',
      topicId: 'tpc-1',
    };
    mocks.findById.mockResolvedValue(written);
    mocks.queryByIds.mockResolvedValue([written]);

    await expect(consume()).resolves.toMatchObject({ id: 'msg-a', imageList, parentId: 'asst-1' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
