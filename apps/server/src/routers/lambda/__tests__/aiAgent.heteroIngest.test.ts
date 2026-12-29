// @vitest-environment node
import { randomBytes } from 'node:crypto';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { type LobeChatDatabase } from '@lobechat/database';
import { agentOperations, topics, workspaceMembers, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { LOCAL_HETEROGENEOUS_AGENT_TYPES } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

// Mock getServerDB to return our test database instance
let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const mockHeteroIngest = vi.fn();
const mockHeteroFinish = vi.fn();

// Stub the service so we can assert on procedure → service wiring without
// pulling in the real Redis-backed StreamEventManager.
vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn().mockImplementation(function () {
    return {
      heteroFinish: mockHeteroFinish,
      heteroIngest: mockHeteroIngest,
    };
  }),
}));

// AgentRuntimeService and AiChatService are constructed by the procedure
// middleware too — stub to keep the test isolated.
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

// Server-only wire types a producer never emits include authorized Go views.
type HeterogeneousAgentStreamEvent = Omit<AgentStreamEvent, 'type'> & {
  type: Exclude<AgentStreamEvent['type'], 'loop_view' | 'member_runtime_end' | 'message_patch'>;
};

const buildEvent = (
  type: HeterogeneousAgentStreamEvent['type'],
  stepIndex: number,
): HeterogeneousAgentStreamEvent => ({
  data: {},
  operationId: 'op-1',
  stepIndex,
  timestamp: 1_700_000_000_000,
  type,
});

describe('aiAgentRouter.heteroIngest / heteroFinish', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    await serverDB.insert(topics).values([
      { id: 'topic-1', title: 'Personal topic 1', userId },
      { id: 'topic-2', title: 'Personal topic 2', userId },
    ]);
    mockHeteroIngest.mockReset();
    mockHeteroFinish.mockReset();
    mockHeteroIngest.mockResolvedValue(undefined);
    mockHeteroFinish.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
    vi.clearAllMocks();
  });

  const createCaller = (
    params: { authKind?: 'operation' | 'user'; authUserId?: string; workspaceId?: string } = {},
  ) => {
    const authUserId = params.authUserId ?? userId;
    return aiAgentRouter.createCaller({
      jwtPayload: { userId: authUserId },
      oidcAuth: {
        ...(params.authKind === 'operation' ? { purpose: 'hetero-operation' } : {}),
        sub: authUserId,
      },
      userId: authUserId,
      workspaceId: params.workspaceId,
    } as any);
  };

  describe('heteroIngest', () => {
    it('rejects forged Go view frames on the legacy ingestion route', async () => {
      const forged = { ...buildEvent('stream_start', 0), type: 'loop_view' };
      await expect(
        createCaller().heteroIngest({
          agentType: 'claude-code',
          events: [forged as HeterogeneousAgentStreamEvent],
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mockHeteroIngest).not.toHaveBeenCalled();
    });

    it('delegates the batch to HeterogeneousAgentService and acks', async () => {
      const events = [
        buildEvent('stream_start', 0),
        buildEvent('stream_chunk', 1),
        buildEvent('stream_end', 2),
        buildEvent('visible_output_end', 2),
        buildEvent('agent_runtime_end', 2),
      ];

      const result = await createCaller().heteroIngest({
        agentType: 'claude-code',
        events,
        operationId: 'op-1',
        topicId: 'topic-1',
      });

      expect(result).toEqual({ ack: true });
      expect(mockHeteroIngest).toHaveBeenCalledTimes(1);
      expect(mockHeteroIngest).toHaveBeenCalledWith({
        agentType: 'claude-code',
        events,
        operationId: 'op-1',
        topicId: 'topic-1',
      });
    });

    it.each(LOCAL_HETEROGENEOUS_AGENT_TYPES)(
      'accepts %s event batches from a local CLI',
      async (agentType) => {
        const events = [buildEvent('stream_start', 0)];

        await createCaller().heteroIngest({
          agentType,
          events,
          operationId: `op-${agentType}`,
          topicId: 'topic-1',
        });

        expect(mockHeteroIngest).toHaveBeenCalledWith({
          agentType,
          events,
          operationId: `op-${agentType}`,
          topicId: 'topic-1',
        });
      },
    );

    it('wraps service errors into INTERNAL_SERVER_ERROR so the CLI ingester retries', async () => {
      mockHeteroIngest.mockRejectedValueOnce(new Error('redis down'));

      await expect(
        createCaller().heteroIngest({
          agentType: 'claude-code',
          events: [buildEvent('stream_chunk', 0)],
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toThrow(/redis down/);
    });

    describe('a tool call id too long to store', () => {
      // Persist the way the real handler does, so the failure is the database's own.
      const ingestToolCall = async (toolCallId: string) => {
        mockHeteroIngest.mockImplementationOnce(() =>
          new MessageModel(serverDB, userId).create({
            content: '',
            plugin: {
              apiName: 'Bash',
              arguments: '{}',
              identifier: 'claude-code',
              type: 'default',
            },
            role: 'tool',
            tool_call_id: toolCallId,
            topicId: 'topic-1',
          }),
        );
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          return await createCaller()
            .heteroIngest({
              agentType: 'claude-code',
              events: [buildEvent('tool_start', 0)],
              operationId: 'op-1',
              topicId: 'topic-1',
            })
            .catch((error: unknown) => error);
        } finally {
          warned.mockRestore();
        }
      };
      // High-entropy, so Postgres cannot compress it under the btree entry limit.
      const signature = randomBytes(6000).toString('base64');

      it('answers 400 with gateway advice for an embedded Gemini thought signature', async () => {
        const error = await ingestToolCall(`call_1765432100__thought__${signature}`);

        expect(error).toMatchObject({ code: 'BAD_REQUEST' });
        expect((error as Error).message).toContain('Gemini thought signature');
        expect((error as Error).message).toContain('thought_signature_in_tool_call_id: false');
      });

      it('answers 400 with a neutral explanation for an id that is only too long', async () => {
        const error = await ingestToolCall(`call_${signature.replaceAll(/[+/=]/g, 'x')}`);

        expect(error).toMatchObject({ code: 'BAD_REQUEST' });
        expect((error as Error).message).toContain('too long to store');
        expect((error as Error).message).not.toMatch(/Gemini|LiteLLM/);
      });
    });

    it('rejects empty batches at the schema layer', async () => {
      await expect(
        createCaller().heteroIngest({
          agentType: 'claude-code',
          events: [],
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toThrow();
    });

    it('rejects unknown agent types at the schema layer', async () => {
      await expect(
        createCaller().heteroIngest({
          // @ts-expect-error — verifying schema validation
          agentType: 'gemini',
          events: [buildEvent('stream_chunk', 0)],
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toThrow();
    });

    it("accepts a device user ingesting and finishing another member's workspace topic", async () => {
      const creatorId = await createTestUser(serverDB);
      const [workspace] = await serverDB
        .insert(workspaces)
        .values({
          name: 'Hetero ingest workspace',
          primaryOwnerId: creatorId,
          slug: `hetero-ingest-${creatorId.slice(0, 8)}`,
        })
        .returning();

      try {
        await serverDB.insert(workspaceMembers).values([
          { role: 'owner', userId: creatorId, workspaceId: workspace.id },
          { role: 'member', userId, workspaceId: workspace.id },
        ]);
        await serverDB.insert(topics).values({
          id: 'workspace-topic',
          title: 'Created by another member',
          userId: creatorId,
          workspaceId: workspace.id,
        });

        const caller = createCaller({ authKind: 'user' });
        const ingestResult = await caller.heteroIngest({
          agentType: 'claude-code',
          events: [buildEvent('stream_chunk', 0)],
          operationId: 'op-workspace',
          topicId: 'workspace-topic',
        });
        const finishResult = await caller.heteroFinish({
          agentType: 'claude-code',
          operationId: 'op-workspace',
          result: 'success',
          topicId: 'workspace-topic',
        });

        expect(ingestResult).toEqual({ ack: true });
        expect(finishResult).toEqual({ ack: true });
        expect(mockHeteroIngest).toHaveBeenCalledWith(
          expect.objectContaining({ topicId: 'workspace-topic' }),
        );
        expect(mockHeteroFinish).toHaveBeenCalledWith(
          expect.objectContaining({ topicId: 'workspace-topic' }),
        );
      } finally {
        await serverDB.delete(workspaces).where(eq(workspaces.id, workspace.id));
        await cleanupTestUser(serverDB, creatorId);
      }
    });

    it('rejects a user who is not a member of the topic workspace', async () => {
      const creatorId = await createTestUser(serverDB);
      const [workspace] = await serverDB
        .insert(workspaces)
        .values({
          name: 'Foreign hetero workspace',
          primaryOwnerId: creatorId,
          slug: `foreign-hetero-${creatorId.slice(0, 8)}`,
        })
        .returning();

      try {
        await serverDB.insert(workspaceMembers).values({
          role: 'owner',
          userId: creatorId,
          workspaceId: workspace.id,
        });
        await serverDB.insert(topics).values({
          id: 'foreign-workspace-topic',
          title: 'Foreign workspace topic',
          userId: creatorId,
          workspaceId: workspace.id,
        });

        await expect(
          createCaller().heteroIngest({
            agentType: 'claude-code',
            events: [buildEvent('stream_chunk', 0)],
            operationId: 'op-foreign',
            topicId: 'foreign-workspace-topic',
          }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      } finally {
        await serverDB.delete(workspaces).where(eq(workspaces.id, workspace.id));
        await cleanupTestUser(serverDB, creatorId);
      }
    });
  });

  /**
   * Regression: an operation-token producer whose run had already been settled
   * was turned away at the auth guard with CONFLICT. The ingester then burned
   * its whole retry budget on a refusal that can never succeed, nothing recorded
   * that the output had been dropped, and `heteroFinish` was rejected by the
   * same guard — so the turn kept its unresolved assistant placeholder.
   */
  describe('callbacks on a terminal operation', () => {
    const terminalOperationId = 'op-terminal';

    const operationTokenCaller = (capabilities: string[]) =>
      aiAgentRouter.createCaller({
        jwtPayload: { userId },
        oidcAuth: {
          aud: 'urn:lobehub:hetero-operation',
          capabilities,
          exp: 2_000_000_000,
          iat: 1_700_000_000,
          iss: 'urn:lobehub:internal',
          jti: 'jti-terminal',
          operation_id: terminalOperationId,
          purpose: 'hetero-operation',
          sub: userId,
        },
        userId,
      } as any);

    beforeEach(async () => {
      await serverDB.insert(agentOperations).values({
        completionReason: 'done',
        id: terminalOperationId,
        status: 'done',
        topicId: 'topic-1',
        userId,
      });
    });

    afterEach(async () => {
      await serverDB.delete(agentOperations).where(eq(agentOperations.id, terminalOperationId));
    });

    it('reaches the service so the refusal and the outcome are reported', async () => {
      mockHeteroIngest.mockResolvedValue({
        accepted: false,
        reason: 'operation-not-running',
      });
      const caller = operationTokenCaller(['hetero:ingest', 'hetero:finish']);

      await expect(
        caller.heteroIngest({
          agentType: 'claude-code',
          events: [buildEvent('stream_chunk', 0)],
          operationId: terminalOperationId,
          topicId: 'topic-1',
        }),
      ).resolves.toEqual({ accepted: false, ack: true, reason: 'operation-not-running' });

      await expect(
        caller.heteroFinish({
          agentType: 'claude-code',
          operationId: terminalOperationId,
          result: 'success',
          topicId: 'topic-1',
        }),
      ).resolves.toEqual({ ack: true });

      expect(mockHeteroIngest).toHaveBeenCalledOnce();
      expect(mockHeteroFinish).toHaveBeenCalledOnce();
    });

    it('does not extend the allowance to token renewal', async () => {
      await expect(
        operationTokenCaller(['hetero:ingest']).refreshHeteroOperationToken({
          operationId: terminalOperationId,
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('still rejects a token scoped to a different operation', async () => {
      await expect(
        operationTokenCaller(['hetero:ingest']).heteroIngest({
          agentType: 'claude-code',
          events: [buildEvent('stream_chunk', 0)],
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mockHeteroIngest).not.toHaveBeenCalled();
    });
  });

  describe('heteroFinish', () => {
    it('forwards finish payload to the service and acks', async () => {
      const result = await createCaller().heteroFinish({
        agentType: 'claude-code',
        operationId: 'op-1',
        result: 'success',
        sessionId: 'cc-session-abc',
        topicId: 'topic-1',
      });

      expect(result).toEqual({ ack: true });
      expect(mockHeteroFinish).toHaveBeenCalledWith({
        agentType: 'claude-code',
        error: undefined,
        operationId: 'op-1',
        result: 'success',
        sessionId: 'cc-session-abc',
        topicId: 'topic-1',
      });
    });

    it.each(LOCAL_HETEROGENEOUS_AGENT_TYPES)(
      'accepts a %s session id for subsequent local CLI resume',
      async (agentType) => {
        await createCaller().heteroFinish({
          agentType,
          operationId: `op-${agentType}`,
          result: 'success',
          sessionId: `${agentType}-session-1`,
          topicId: 'topic-1',
        });

        expect(mockHeteroFinish).toHaveBeenCalledWith(
          expect.objectContaining({
            agentType,
            sessionId: `${agentType}-session-1`,
          }),
        );
      },
    );

    it('passes through error classification', async () => {
      await createCaller().heteroFinish({
        agentType: 'codex',
        error: { message: 'auth required', type: 'AuthRequired' },
        operationId: 'op-2',
        result: 'error',
        topicId: 'topic-2',
      });

      expect(mockHeteroFinish).toHaveBeenCalledWith(
        expect.objectContaining({
          error: { message: 'auth required', type: 'AuthRequired' },
          result: 'error',
        }),
      );
    });

    it('rejects unknown result values at the schema layer', async () => {
      await expect(
        createCaller().heteroFinish({
          agentType: 'claude-code',
          // @ts-expect-error — verifying schema validation
          result: 'maybe',
          operationId: 'op-1',
          topicId: 'topic-1',
        }),
      ).rejects.toThrow();
    });
  });
});
