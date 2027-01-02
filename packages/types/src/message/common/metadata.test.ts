import { describe, expect, it } from 'vitest';

import { RequestTrigger } from '../../agentRuntime';
import { UpdateMessageParamsSchema } from '../db/params';
import {
  ClientMessageMetadataSchema,
  MessageMetadataSchema,
  omitServerOwnedMessageMetadata,
} from './metadata';

describe('MessageMetadataSchema', () => {
  it.each(['5m', '1h'])('keeps a %s replay estimate separate from prompt cache timing', (ttl) => {
    const metadata = MessageMetadataSchema.parse({ promptCacheEstimate: ttl });

    expect(metadata).toHaveProperty('promptCacheEstimate', ttl);
    expect(metadata).not.toHaveProperty('promptCache');
  });

  it('rejects unknown prompt cache estimates', () => {
    expect(MessageMetadataSchema.safeParse({ promptCacheEstimate: 'auto' }).success).toBe(false);
  });

  it.each([
    { action: 'create', targets: [{ taskId: 'task-1' }], type: 'task' },
    {
      args: { title: 'one' },
      data: { body: 'untruncated' },
      provider: 'example',
      toolName: 'create',
      type: 'skill',
    },
    {
      action: 'register',
      document: { documentId: 'doc-1', changeType: 'created', toolName: 'createDocument' },
      type: 'document',
    },
    { action: 'delete', document: { documentId: 'doc-1' }, type: 'document' },
    {
      action: 'register',
      canvas: {
        canvasId: 'canvas-1',
        title: 'one',
        toolName: 'createCanvas',
        metadata: {
          entry: 'index.html',
          fileCount: 1,
          manifestKey: 'manifest',
          runtimeMajor: 1,
          totalSize: 10,
        },
      },
      type: 'canvas',
    },
  ])('preserves a complete durable $type Work registration intent', (intent) => {
    expect(MessageMetadataSchema.parse({ toolWorkRegistration: intent })).toEqual({
      toolWorkRegistration: intent,
    });
  });

  it('rejects malformed durable Work identities', () => {
    expect(
      MessageMetadataSchema.safeParse({
        toolWorkRegistration: {
          type: 'document',
          action: 'register',
          document: { documentId: 42 },
        },
      }).success,
    ).toBe(false);
  });

  it('preserves the native Codex turn separately from message item provenance', () => {
    const metadata = {
      codexTurnId: 'turn-7',
      heteroMessageId: 'item-3',
      heteroSessionId: 'native-thread',
    };
    expect(MessageMetadataSchema.parse(metadata)).toEqual(metadata);
  });
  it('preserves explicit internal agent-dispatch semantics', () => {
    const parsed = MessageMetadataSchema.parse({
      agentDispatch: { kind: 'callAgent', visibility: 'internal' },
      unknown: 'stripped',
    });

    expect(parsed).toEqual({
      agentDispatch: { kind: 'callAgent', visibility: 'internal' },
    });
  });

  it('preserves request trigger metadata during runtime parsing', () => {
    const parsed = MessageMetadataSchema.parse({
      trigger: RequestTrigger.Onboarding,
      unknown: 'stripped',
    });

    expect(parsed).toEqual({ trigger: RequestTrigger.Onboarding });
  });

  it('preserves hetero-agent session provenance so it is not stripped on writes', () => {
    const parsed = MessageMetadataSchema.parse({
      heteroMessageId: 'cc-1',
      heteroSessionId: 'sess-A',
      unknown: 'stripped',
    });

    expect(parsed).toEqual({ heteroMessageId: 'cc-1', heteroSessionId: 'sess-A' });
  });

  it('preserves the operation id provenance stamp so it is not stripped on writes', () => {
    const parsed = MessageMetadataSchema.parse({
      operationId: 'op-1',
      unknown: 'stripped',
    });

    expect(parsed).toEqual({ operationId: 'op-1' });
  });

  it('preserves the durable heterogeneous tool-state watermark', () => {
    const parsed = MessageMetadataSchema.parse({
      heterogeneousToolStateOperationId: 'op-1',
      heterogeneousToolStateSeq: 4,
    });

    expect(parsed).toEqual({
      heterogeneousToolStateOperationId: 'op-1',
      heterogeneousToolStateSeq: 4,
    });
  });

  it('preserves the agent sender block so an agent → agent turn keeps its author', () => {
    const parsed = MessageMetadataSchema.parse({
      agentSender: {
        agentId: 'agt_coco',
        avatar: 'https://a.com/coco.png',
        name: 'Coco',
        title: 'Product Agent',
        topicId: 'tpc_source',
        topicTitle: 'Release risk review',
      },
      unknown: 'stripped',
    });

    expect(parsed).toEqual({
      agentSender: {
        agentId: 'agt_coco',
        avatar: 'https://a.com/coco.png',
        name: 'Coco',
        title: 'Product Agent',
        topicId: 'tpc_source',
        topicTitle: 'Release risk review',
      },
    });
  });
});

/**
 * `agentSender` renders a message as another agent's, so only the server may
 * write it — a client must not be able to forge it through a message write.
 */
describe('client-writable message metadata', () => {
  const timing = { requestStartedAt: 1700000000000, ttlSeconds: 3600 };
  const promptCache = Object.freeze({ ...timing, explicitOneHour: true });
  const server = { collapsed: true, promptCache, promptCacheEstimate: '1h' };
  const writable = { collapsed: true, promptCache: timing };

  it('keeps server replay decisions when reading stored metadata', () => {
    expect(MessageMetadataSchema.parse(server)).toEqual(server);
  });

  it('drops replay decisions from client metadata and message updates', () => {
    expect(ClientMessageMetadataSchema.parse(server)).toEqual(writable);
    expect(UpdateMessageParamsSchema.parse({ metadata: server }).metadata).toEqual(writable);
  });

  it('drops either replay field from untyped writes without mutating the original timing', () => {
    expect(omitServerOwnedMessageMetadata({ custom: 1, promptCacheEstimate: '5m' })).toEqual({
      custom: 1,
    });
    expect(omitServerOwnedMessageMetadata({ custom: 1, promptCache })).toEqual({
      custom: 1,
      promptCache: timing,
    });
    expect(omitServerOwnedMessageMetadata({ promptCache: { explicitOneHour: true } })).toEqual({});
    expect(omitServerOwnedMessageMetadata(server)).toEqual(writable);
    expect(omitServerOwnedMessageMetadata(writable)).toBe(writable);
  });

  it('drops a forged conversation mode from untyped client metadata', () => {
    expect(omitServerOwnedMessageMetadata({ conversationMode: 'agent', custom: 1 })).toEqual({
      custom: 1,
    });
  });
  it('drops a forged send time from typed and untyped client metadata', () => {
    const sentAt = { time: '2020-01-01T00:00:00+00:00', timezone: 'UTC' };
    expect(ClientMessageMetadataSchema.parse({ collapsed: true, sentAt })).toEqual({
      collapsed: true,
    });
    expect(omitServerOwnedMessageMetadata({ custom: 1, sentAt })).toEqual({ custom: 1 });
  });

  it('keeps a server-stamped send time on persisted metadata', () => {
    const sentAt = { time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' };
    expect(MessageMetadataSchema.parse({ sentAt })).toEqual({ sentAt });
  });
  const forged = { agentId: 'agt_victim', name: 'Victim Agent' };

  it('drops agentSender from client metadata and keeps the rest', () => {
    expect(ClientMessageMetadataSchema.parse({ agentSender: forged, collapsed: true })).toEqual({
      collapsed: true,
    });
  });

  it('never lets a client name the run a steered message joined', () => {
    const forgedSteer = { custom: 1, steer: true, steerOperationId: 'op' };
    const joinedNone = { steer: true, steerOperationId: null };
    expect(ClientMessageMetadataSchema.parse({ steer: true, steerOperationId: 'op' })).toEqual(
      joinedNone,
    );
    expect(ClientMessageMetadataSchema.parse({ steer: true })).toEqual(joinedNone);
    expect(ClientMessageMetadataSchema.parse({ steerOperationId: 'op' })).toEqual({});
    expect(omitServerOwnedMessageMetadata(forgedSteer)).toEqual({ custom: 1, ...joinedNone });
    expect(omitServerOwnedMessageMetadata({ custom: 1, steerOperationId: 'op' })).toEqual({
      custom: 1,
    });
    expect(MessageMetadataSchema.parse(joinedNone)).toEqual(joinedNone);
  });

  it('drops agentSender from a message.update payload', () => {
    const parsed = UpdateMessageParamsSchema.parse({
      content: 'edited',
      metadata: { agentSender: forged, collapsed: true },
    });

    expect(parsed.metadata).toEqual({ collapsed: true });
  });

  it('drops agentSender from untyped metadata without touching other keys', () => {
    expect(omitServerOwnedMessageMetadata({ agentSender: forged, custom: 1 })).toEqual({
      custom: 1,
    });
    expect(omitServerOwnedMessageMetadata(undefined)).toBeUndefined();
    const clean = { custom: 1 };
    expect(omitServerOwnedMessageMetadata(clean)).toBe(clean);
  });
});
