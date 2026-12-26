import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

import {
  AgentStateManager,
  resetSlimAgentStateCache,
  resetStatePartCache,
} from '../AgentStateManager';

// Mock Redis client. Hoisted so individual tests can assert on the exact
// payloads handed to `setex` / `lpush`.
const { redisMock, pipelineMock } = vi.hoisted(() => {
  const pipelineMock = {
    // Every queued command succeeded; these saves store no parts, so the replies are not read.
    exec: vi.fn(async () => []),
    expire: vi.fn(),
    hget: vi.fn(),
    hmset: vi.fn(),
    lpush: vi.fn(),
    ltrim: vi.fn(),
    setex: vi.fn(),
  };
  const redisMock = {
    del: vi.fn(),
    eval: vi.fn(),
    exists: vi.fn(),
    expire: vi.fn(),
    get: vi.fn(),
    hget: vi.fn(),
    hgetall: vi.fn(),
    hmget: vi.fn(),
    hmset: vi.fn(),
    keys: vi.fn(),
    mget: vi.fn(),
    multi: vi.fn(() => pipelineMock),
    pipeline: vi.fn(),
    quit: vi.fn(),
    set: vi.fn(),
    setex: vi.fn(),
  };
  return { pipelineMock, redisMock };
});

vi.mock('../redis', () => ({
  getAgentRuntimeRedisClient: () => redisMock,
}));

vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: vi.fn(),
}));

/** An `hmget` mock answering from a stored hash. */
const hmgetFrom =
  (hash: Record<string, string | undefined>) =>
  async (_key: string, ...fields: string[]) =>
    fields.map((field) => hash[field] ?? null);

const mockSlimFlag = (enabled: boolean) =>
  vi
    .mocked(getServerFeatureFlagsStateFromRuntimeConfig)
    .mockResolvedValue({ enableSlimAgentState: enabled } as any);

describe('AgentStateManager', () => {
  let stateManager: AgentStateManager;

  beforeEach(() => {
    vi.clearAllMocks();
    // One blob per operation; `AgentStateManager.parts.test.ts` covers the shared parts.
    vi.stubEnv('AGENT_RUNTIME_STATE_PARTS', '0');
    resetSlimAgentStateCache();
    resetStatePartCache();
    mockSlimFlag(false);
    stateManager = new AgentStateManager();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  describe('createOperationMetadata', () => {
    it('should create operation metadata successfully', async () => {
      const operationId = 'test-operation-id';
      const data = {
        modelRuntimeConfig: { model: 'gpt-4' },
        userId: 'user-123',
      };

      await expect(stateManager.createOperationMetadata(operationId, data)).resolves.not.toThrow();
    });

    it('round-trips the client member_runtime_end declaration', async () => {
      await stateManager.createOperationMetadata('op-supervisor', {
        acceptsMemberRuntimeEnd: true,
        userId: 'user-123',
      });
      const stored = redisMock.hmset.mock.calls.at(-1)?.[1] as Record<string, string>;
      expect(stored.acceptsMemberRuntimeEnd).toBe('true');

      redisMock.hmget.mockImplementationOnce(hmgetFrom(stored));
      const meta = await stateManager.getOperationMetadata('op-supervisor');
      expect(meta?.acceptsMemberRuntimeEnd).toBe(true);

      redisMock.hmget.mockImplementationOnce(
        hmgetFrom({ ...stored, acceptsMemberRuntimeEnd: undefined }),
      );
      expect((await stateManager.getOperationMetadata('op-old'))?.acceptsMemberRuntimeEnd).toBe(
        undefined,
      );
    });

    it('round-trips the client image_tool_error_card declaration in operation metadata', async () => {
      await stateManager.createOperationMetadata('op-img-card', {
        acceptsImageToolErrorCard: true,
        userId: 'user-123',
      });
      const stored = redisMock.hmset.mock.calls.at(-1)?.[1] as Record<string, string>;
      expect(stored.acceptsImageToolErrorCard).toBe('true');

      redisMock.hmget.mockImplementationOnce(hmgetFrom(stored));
      const meta = await stateManager.getOperationMetadata('op-img-card');
      expect(meta?.acceptsImageToolErrorCard).toBe(true);

      redisMock.hmget.mockImplementationOnce(
        hmgetFrom({ ...stored, acceptsImageToolErrorCard: undefined }),
      );
      expect(
        (await stateManager.getOperationMetadata('op-old-img'))?.acceptsImageToolErrorCard,
      ).toBe(undefined);
    });
  });

  describe('saveAgentState', () => {
    it('should save agent state successfully', async () => {
      const operationId = 'test-operation-id';
      const state = {
        cost: { total: 100 },
        status: 'done' as const,
        stepCount: 5,
      };

      await expect(stateManager.saveAgentState(operationId, state as any)).resolves.not.toThrow();
    });

    it('should save agent state with running status', async () => {
      const operationId = 'test-operation-id';
      const state = {
        cost: { total: 50 },
        status: 'running' as const,
        stepCount: 3,
      };

      await expect(stateManager.saveAgentState(operationId, state as any)).resolves.not.toThrow();
    });

    it('writes the status to the metadata hash in the same MULTI as the blob', async () => {
      await stateManager.saveAgentState('op-meta', {
        cost: { total: 2 },
        status: 'interrupted',
        stepCount: 3,
      } as any);

      expect(redisMock.multi).toHaveBeenCalledTimes(1);
      expect(pipelineMock.setex).toHaveBeenCalledWith(
        'agent_runtime_state:op-meta',
        2 * 3600,
        expect.any(String),
      );
      expect(pipelineMock.hmset).toHaveBeenCalledWith(
        'agent_runtime_meta:op-meta',
        expect.objectContaining({ status: 'interrupted', totalCost: 2 }),
      );
      expect(pipelineMock.exec).toHaveBeenCalledTimes(1);
      expect(redisMock.setex).not.toHaveBeenCalled();
      expect(redisMock.hmset).not.toHaveBeenCalled();
    });

    it('omits the messages array from the persisted state blob', async () => {
      const state = {
        cost: { total: 1 },
        messages: [{ content: 'x'.repeat(1000), id: 'msg-1', role: 'user' }],
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
        status: 'running' as const,
        stepCount: 1,
      };

      await stateManager.saveAgentState('op-strip', state as any);

      const serialized = pipelineMock.setex.mock.calls.at(-1)?.[2] as string;
      expect(JSON.parse(serialized).messages).toBeUndefined();
      // Other fields are retained.
      expect(JSON.parse(serialized).status).toBe('running');
    });

    it.each([undefined, { agentId: 'agent-1' }, { topicId: 'topic-1' }])(
      'keeps private transcripts without a rehydratable origin: %j',
      async (origin) => {
        const messages = [{ content: 'private transcript', id: 'private-1', role: 'user' }];
        const state = { messages, origin, status: 'running', stepCount: 1 };
        await stateManager.saveAgentState('private-op', state as any);
        const serialized = pipelineMock.setex.mock.calls.at(-1)?.[2] as string;
        expect(JSON.parse(serialized).messages).toEqual(messages);

        await stateManager.saveStepResult('private-op', {
          executionTime: 1,
          newState: state as any,
          stepIndex: 1,
        });
        const stepState = pipelineMock.setex.mock.calls.at(-1)?.[2] as string;
        expect(JSON.parse(stepState).messages).toEqual(messages);
      },
    );

    it('keeps the full messages array when an ephemeral (id-less) message is present', async () => {
      const state = {
        cost: { total: 1 },
        messages: [
          { content: 'persisted history', id: 'msg-1', role: 'user' },
          // ephemeral supervisor instruction — never written to the DB (no id)
          { content: 'respond to the group', role: 'user' },
        ],
        status: 'running' as const,
        stepCount: 1,
      };

      await stateManager.saveAgentState('op-ephemeral', state as any);

      const serialized = pipelineMock.setex.mock.calls.at(-1)?.[2] as string;
      const persisted = JSON.parse(serialized);
      expect(persisted.messages).toHaveLength(2);
      expect(persisted.messages[1].content).toBe('respond to the group');
    });
  });

  describe('loadAgentStatus', () => {
    it('reads the status from the metadata hash without loading the blob', async () => {
      redisMock.hget.mockResolvedValueOnce('interrupted');

      await expect(stateManager.loadAgentStatus('op-status')).resolves.toBe('interrupted');
      expect(redisMock.hget).toHaveBeenCalledWith('agent_runtime_meta:op-status', 'status');
      expect(redisMock.get).not.toHaveBeenCalled();
    });

    it('falls back to the blob when the hash has no status', async () => {
      redisMock.hget.mockResolvedValueOnce(null);
      redisMock.get.mockResolvedValueOnce(JSON.stringify({ status: 'done', stepCount: 2 }));

      await expect(stateManager.loadAgentStatus('op-legacy')).resolves.toBe('done');
      expect(redisMock.get).toHaveBeenCalledWith('agent_runtime_state:op-legacy');
    });

    it('returns null when neither the hash nor the blob exists', async () => {
      redisMock.hget.mockResolvedValueOnce(null);
      redisMock.get.mockResolvedValueOnce(null);

      await expect(stateManager.loadAgentStatus('op-missing')).resolves.toBeNull();
    });
  });

  describe('isStopped', () => {
    const mockReplies = (...replies: [Error | null, unknown][]) => {
      const pipeline = { exec: vi.fn(async () => replies), exists: vi.fn(), hget: vi.fn() };
      pipeline.exists.mockReturnValue(pipeline);
      pipeline.hget.mockReturnValue(pipeline);
      redisMock.pipeline.mockReturnValue(pipeline);
    };

    it.each([
      ['the sentinel is set', 1, 'running', true],
      ['only the status says so', 0, 'interrupted', true],
      ['neither says so', 0, 'running', false],
    ])('answers in one round trip when %s', async (_name, sentinel, status, stopped) => {
      mockReplies([null, sentinel], [null, status]);

      await expect(stateManager.isStopped('op-1')).resolves.toBe(stopped);
      expect(redisMock.hget).not.toHaveBeenCalled();
      expect(redisMock.get).not.toHaveBeenCalled();
    });

    it('asks the blob when the hash has no status', async () => {
      mockReplies([null, 0], [null, null]);
      redisMock.hget.mockResolvedValueOnce(null);
      redisMock.get.mockResolvedValueOnce(JSON.stringify({ status: 'interrupted' }));

      await expect(stateManager.isStopped('op-1')).resolves.toBe(true);
    });

    it('rejects when a read failed', async () => {
      mockReplies([null, 0], [new Error('redis down'), null]);

      await expect(stateManager.isStopped('op-1')).rejects.toThrow('redis down');
    });
  });

  describe('saveStepResult', () => {
    it('should save step result successfully when status is done', async () => {
      const operationId = 'test-operation-id';
      const stepResult = {
        executionTime: 1000,
        newState: {
          cost: { total: 200 },
          status: 'done' as const,
          stepCount: 10,
        },
        stepIndex: 10,
      };

      await expect(
        stateManager.saveStepResult(operationId, stepResult as any),
      ).resolves.not.toThrow();
    });

    it('should save step result successfully when status is not done', async () => {
      const operationId = 'test-operation-id';
      const stepResult = {
        executionTime: 500,
        newState: {
          cost: { total: 75 },
          status: 'running' as const,
          stepCount: 3,
        },
        stepIndex: 3,
      };

      await expect(
        stateManager.saveStepResult(operationId, stepResult as any),
      ).resolves.not.toThrow();
    });

    it('strips messages from the persisted state and never persists step events', async () => {
      const stepResult = {
        events: [
          {
            finalState: {
              messages: [{ content: 'big assistant answer', role: 'assistant' }],
              status: 'done',
            },
            reason: 'completed',
            type: 'done',
          },
        ],
        executionTime: 1,
        newState: {
          cost: { total: 1 },
          messages: [{ content: 'x'.repeat(1000), id: 'msg-1', role: 'user' }],
          origin: { agentId: 'agent-1', topicId: 'topic-1' },
          status: 'done' as const,
          stepCount: 1,
        },
        stepIndex: 1,
      };

      await stateManager.saveStepResult('op-strip-step', stepResult as any);

      const stateValue = pipelineMock.setex.mock.calls.at(-1)?.[2] as string;
      expect(JSON.parse(stateValue).messages).toBeUndefined();

      // Events reach clients via the live stream and land in the operation
      // trace; the Redis list they used to fill had no readers.
      const lpushKeys = pipelineMock.lpush.mock.calls.map((c) => c[0] as string);
      expect(lpushKeys).toEqual(['agent_runtime_steps:op-strip-step']);
    });
  });

  // The tool set is immutable, the heaviest thing on the state, and re-written
  // at every step; it lives in its own key written once per process and is
  // re-attached on load. Distinct operationIds per test: the write-once cache
  // is process-global and survives `clearAllMocks`.
  describe('operationToolSet externalization', () => {
    const toolSet = { enabledToolIds: ['foo'], manifestMap: { foo: { api: [] } }, tools: [{}] };

    it('writes the tool set to its own key and strips it from the state blob', async () => {
      await stateManager.saveAgentState('op-ots-strip', {
        operationToolSet: toolSet,
        status: 'running',
        stepCount: 1,
      } as any);

      expect(redisMock.setex).toHaveBeenCalledWith(
        'agent_runtime_toolset:op-ots-strip',
        2 * 3600,
        JSON.stringify(toolSet),
      );
      const blob = pipelineMock.setex.mock.calls.find(
        (c) => c[0] === 'agent_runtime_state:op-ots-strip',
      );
      expect(JSON.parse(blob![2] as string).operationToolSet).toBeUndefined();
      expect(JSON.parse(blob![2] as string).status).toBe('running');
    });

    it('writes the tool set once per process and only refreshes its TTL after that', async () => {
      const op = 'op-ots-once';
      const state = { operationToolSet: toolSet, status: 'running', stepCount: 1 } as any;

      await stateManager.saveAgentState(op, state);
      await stateManager.saveAgentState(op, state);

      const writes = redisMock.setex.mock.calls.filter(
        (c) => c[0] === `agent_runtime_toolset:${op}`,
      );
      expect(writes).toHaveLength(1);
      expect(pipelineMock.expire).toHaveBeenCalledWith(`agent_runtime_toolset:${op}`, 2 * 3600);
    });

    it('refreshes the tool-set TTL inside the step pipeline and strips the blob', async () => {
      const op = 'op-ots-step';
      await stateManager.saveStepResult(op, {
        executionTime: 1,
        newState: { operationToolSet: toolSet, status: 'running', stepCount: 1 },
        stepIndex: 1,
      } as any);

      expect(redisMock.setex).toHaveBeenCalledWith(
        `agent_runtime_toolset:${op}`,
        2 * 3600,
        JSON.stringify(toolSet),
      );
      expect(pipelineMock.expire).toHaveBeenCalledWith(`agent_runtime_toolset:${op}`, 2 * 3600);
      const blob = pipelineMock.setex.mock.calls.find((c) => c[0] === `agent_runtime_state:${op}`);
      expect(JSON.parse(blob![2] as string).operationToolSet).toBeUndefined();
    });

    it('re-attaches the tool set from its key when the loaded blob has none', async () => {
      const op = 'op-ots-load';
      redisMock.get.mockImplementation((key: string) =>
        key === `agent_runtime_state:${op}`
          ? JSON.stringify({ status: 'running', stepCount: 2 })
          : key === `agent_runtime_toolset:${op}`
            ? JSON.stringify(toolSet)
            : null,
      );

      const loaded = await stateManager.loadAgentState(op);
      expect(loaded?.operationToolSet).toEqual(toolSet);
    });

    it('leaves an inline (legacy / rolling-deploy) tool set untouched', async () => {
      const op = 'op-ots-inline';
      const inline = { enabledToolIds: [], manifestMap: { bar: {} }, tools: [] };
      redisMock.get.mockImplementation((key: string) =>
        key === `agent_runtime_state:${op}`
          ? JSON.stringify({ operationToolSet: inline, status: 'running', stepCount: 1 })
          : null,
      );

      const loaded = await stateManager.loadAgentState(op);
      expect(loaded?.operationToolSet).toEqual(inline);
      expect(redisMock.get).not.toHaveBeenCalledWith(`agent_runtime_toolset:${op}`);
    });
  });

  describe('slim state (agent_runtime_slim_state)', () => {
    const manifest = { api: [{ name: 'x' }], identifier: 'x' };
    const toolSet = {
      enabledToolIds: ['x'],
      manifestMap: { x: manifest },
      sourceMap: {},
      tools: [{ function: { name: 'x' } }],
    };
    const expertise = { renderedContext: 'expert' };
    const origin = { userId: 'user-slim' };
    const buildState = () => ({
      activatedStepTools: [{ activatedAtStep: 1, id: 'x', manifest, source: 'discovery' }],
      expertise,
      initialContext: { payload: { tools: toolSet.tools }, phase: 'user_input' },
      operationToolSet: toolSet,
      origin,
      status: 'running',
      stepCount: 2,
      world: { expertise },
    });

    const stepBlob = (op: string) =>
      JSON.parse(
        pipelineMock.setex.mock.calls.find((c) => c[0] === `agent_runtime_state:${op}`)![2],
      );

    beforeEach(() => {
      delete process.env.AGENT_RUNTIME_SLIM_STATE;
    });

    afterAll(() => {
      delete process.env.AGENT_RUNTIME_SLIM_STATE;
    });

    it('leaves the copies out of the step blob when the flag is on', async () => {
      mockSlimFlag(true);
      const op = 'op-slim-on';

      await stateManager.saveStepResult(op, {
        executionTime: 1,
        newState: buildState(),
        stepIndex: 2,
      } as any);

      const blob = stepBlob(op);
      expect(blob.initialContext.payload.tools).toBeUndefined();
      expect(blob.activatedStepTools[0].manifest).toBeUndefined();
      expect(blob.expertise).toBeUndefined();
      expect(blob.world.expertise).toEqual(expertise);
      expect(blob.__slim).toEqual({ activatedManifests: [0], expertise: true, payloadTools: true });
    });

    it('loads a slimmed blob back to the full state', async () => {
      mockSlimFlag(true);
      const op = 'op-slim-load';
      await stateManager.saveStepResult(op, {
        executionTime: 1,
        newState: buildState(),
        stepIndex: 2,
      } as any);
      const stored = pipelineMock.setex.mock.calls.find(
        (c) => c[0] === `agent_runtime_state:${op}`,
      )![2];
      redisMock.get.mockImplementation(async (key: string) =>
        key === `agent_runtime_toolset:${op}` ? JSON.stringify(toolSet) : stored,
      );

      const loaded = await new AgentStateManager().loadAgentState(op);

      expect(loaded).toMatchObject(JSON.parse(JSON.stringify(buildState())));
      expect((loaded as any).__slim).toBeUndefined();
    });

    it('keeps the blob unchanged when the flag is off', async () => {
      mockSlimFlag(false);
      const op = 'op-slim-off';
      const { operationToolSet: _toolSet, ...expected } = buildState();

      await stateManager.saveStepResult(op, {
        executionTime: 1,
        newState: buildState(),
        stepIndex: 2,
      } as any);

      expect(stepBlob(op)).toEqual(JSON.parse(JSON.stringify(expected)));
    });

    it("AGENT_RUNTIME_SLIM_STATE='0' overrides an enabled flag", async () => {
      process.env.AGENT_RUNTIME_SLIM_STATE = '0';
      mockSlimFlag(true);
      const op = 'op-slim-env-off';

      await stateManager.saveStepResult(op, {
        executionTime: 1,
        newState: buildState(),
        stepIndex: 2,
      } as any);

      const blob = stepBlob(op);
      expect(blob.__slim).toBeUndefined();
      expect(blob.initialContext.payload.tools).toEqual(toolSet.tools);
      expect(blob.operationToolSet).toBeUndefined();
    });

    it('resolves the flag for the owner once per cache window', async () => {
      mockSlimFlag(true);
      const op = 'op-slim-one-read';

      for (const stepIndex of [2, 3]) {
        await stateManager.saveStepResult(op, {
          executionTime: 1,
          newState: buildState(),
          stepIndex,
        } as any);
      }

      // The per-step write must not pay a flag lookup on every step.
      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledWith('user-slim');
      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledTimes(1);
    });

    it('resolves the flag per operation owner', async () => {
      mockSlimFlag(true);

      for (const userId of ['user-a', 'user-b']) {
        await stateManager.saveAgentState(`op-slim-owner-${userId}`, {
          ...buildState(),
          origin: { userId },
        } as any);
      }

      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledWith('user-a');
      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledWith('user-b');
      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledTimes(2);
    });

    it('does not slim, and does not cache, a failed resolution', async () => {
      vi.mocked(getServerFeatureFlagsStateFromRuntimeConfig)
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValue({ enableSlimAgentState: true } as any);
      const op = 'op-slim-error-retry';

      for (const stepIndex of [2, 3]) {
        await stateManager.saveStepResult(op, {
          executionTime: 1,
          newState: buildState(),
          stepIndex,
        } as any);
      }

      expect(getServerFeatureFlagsStateFromRuntimeConfig).toHaveBeenCalledTimes(2);
      const blobs = pipelineMock.setex.mock.calls
        .filter((c) => c[0] === `agent_runtime_state:${op}`)
        .map((c) => JSON.parse(c[2] as string));
      // The tool set is stripped either way; only the retry is slimmed.
      expect(blobs[0].operationToolSet).toBeUndefined();
      expect(blobs[0].__slim).toBeUndefined();
      expect(blobs.at(-1).__slim).toBeDefined();
    });
  });

  describe('step execution lock', () => {
    it('claims an operation-scoped lock with the provided owner token', async () => {
      redisMock.eval.mockResolvedValue(1);

      await expect(stateManager.tryClaimStep('op-lock', 3, 120, 'owner-1')).resolves.toBe(true);

      const [script, keyCount, key, owner, ttl] = redisMock.eval.mock.calls[0];
      expect(script).toContain("'NX'");
      expect(keyCount).toBe(1);
      expect(key).toBe('agent_runtime_operation_lock:op-lock');
      expect(owner).toBe('owner-1');
      expect(ttl).toBe('120');
    });

    it('re-enters a lock the same owner already holds', async () => {
      // The inline step loop runs several steps under one lock. Re-entry keeps
      // the lock unbroken across step boundaries; owner tokens carry a random
      // UUID, so only the invocation that took the lock can present its token.
      redisMock.eval.mockResolvedValue(1);

      await expect(stateManager.tryClaimStep('op-lock', 4, 120, 'owner-1')).resolves.toBe(true);

      const script = redisMock.eval.mock.calls[0][0] as string;
      expect(script).toContain("redis.call('get', KEYS[1]) == ARGV[1]");
      expect(script).toContain("redis.call('expire', KEYS[1], ARGV[2])");
    });

    it('refuses a lock held by a different owner', async () => {
      redisMock.eval.mockResolvedValue(0);

      await expect(stateManager.tryClaimStep('op-lock', 5, 120, 'owner-2')).resolves.toBe(false);
    });

    it('refreshes only the lock owned by the caller', async () => {
      redisMock.eval.mockResolvedValue(1);

      await expect(stateManager.refreshStepLock('op-lock', 4, 120, 'owner-1')).resolves.toBe(true);

      expect(redisMock.eval).toHaveBeenCalledWith(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end",
        1,
        'agent_runtime_operation_lock:op-lock',
        'owner-1',
        '120',
      );
    });

    it('releases only the lock owned by the caller', async () => {
      redisMock.eval.mockResolvedValue(1);

      await stateManager.releaseStepLock('op-lock', 5, 'owner-1');

      expect(redisMock.eval).toHaveBeenCalledWith(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        'agent_runtime_operation_lock:op-lock',
        'owner-1',
      );
    });
  });

  describe('interrupt sentinel', () => {
    it('markInterrupted writes a small sentinel key with the state TTL', async () => {
      await stateManager.markInterrupted('op-int');

      expect(redisMock.setex).toHaveBeenCalledWith('agent_runtime_interrupt:op-int', 2 * 3600, '1');
    });

    it('isInterrupted checks key existence instead of loading the state blob', async () => {
      redisMock.exists.mockResolvedValueOnce(1);
      expect(await stateManager.isInterrupted('op-int')).toBe(true);

      redisMock.exists.mockResolvedValueOnce(0);
      expect(await stateManager.isInterrupted('op-int')).toBe(false);

      expect(redisMock.exists).toHaveBeenCalledWith('agent_runtime_interrupt:op-int');
      expect(redisMock.get).not.toHaveBeenCalled();
    });

    it('isStepLockHeld checks the step lock key', async () => {
      redisMock.exists.mockResolvedValueOnce(1);
      expect(await stateManager.isStepLockHeld('op-lock')).toBe(true);

      redisMock.exists.mockResolvedValueOnce(0);
      expect(await stateManager.isStepLockHeld('op-lock')).toBe(false);

      expect(redisMock.exists).toHaveBeenCalledWith('agent_runtime_operation_lock:op-lock');
    });

    it('isStepLockHeld fails open on a Redis error', async () => {
      // Reporting "free" would make a caller give up on a step that may be running.
      vi.spyOn(console, 'error').mockImplementation(() => {});
      redisMock.exists.mockRejectedValueOnce(new Error('redis down'));

      expect(await stateManager.isStepLockHeld('op-lock')).toBe(true);
    });

    it('deleteAgentOperation removes the sentinel with the other keys', async () => {
      const pipeline = { del: vi.fn(), exec: vi.fn(async () => []) };
      pipeline.del.mockReturnValue(pipeline);
      redisMock.pipeline.mockReturnValueOnce(pipeline);

      await stateManager.deleteAgentOperation('op-del');

      expect(redisMock.del).not.toHaveBeenCalled();
      expect(pipeline.del.mock.calls).toEqual([
        ['agent_runtime_state:op-del'],
        ['agent_runtime_toolset:op-del'],
        ['agent_runtime_steps:op-del'],
        ['agent_runtime_meta:op-del'],
        ['agent_runtime_interrupt:op-del'],
        ['agent_runtime_queued_messages:op-del'],
        ['agent_runtime_inline_resume:op-del'],
      ]);
      expect(pipeline.exec).toHaveBeenCalledTimes(1);
    });
  });

  describe('queued messages flag', () => {
    it('setQueuedMessages(true) writes a small key with the state TTL', async () => {
      await stateManager.setQueuedMessages('op-q', true);

      expect(redisMock.setex).toHaveBeenCalledWith(
        'agent_runtime_queued_messages:op-q',
        2 * 3600,
        '1',
      );
    });

    it('keeps the Follow-up behavior the client named, for the step boundary to read', async () => {
      await stateManager.setQueuedMessages('op-q', true, 'queue');

      expect(redisMock.setex).toHaveBeenCalledWith(
        'agent_runtime_queued_messages:op-q',
        2 * 3600,
        'queue',
      );

      redisMock.get.mockResolvedValueOnce('queue');
      expect(await stateManager.getQueuedMessagesMode('op-q')).toBe('queue');
      // An older client wrote `1`: the setting decides.
      redisMock.get.mockResolvedValueOnce('1');
      expect(await stateManager.getQueuedMessagesMode('op-q')).toBeUndefined();
    });

    it('setQueuedMessages(false) deletes the key', async () => {
      await stateManager.setQueuedMessages('op-q', false);

      expect(redisMock.del).toHaveBeenCalledWith('agent_runtime_queued_messages:op-q');
      expect(redisMock.setex).not.toHaveBeenCalled();
    });

    it('hasQueuedMessages checks key existence instead of loading the state blob', async () => {
      redisMock.exists.mockResolvedValueOnce(1);
      expect(await stateManager.hasQueuedMessages('op-q')).toBe(true);

      redisMock.exists.mockResolvedValueOnce(0);
      expect(await stateManager.hasQueuedMessages('op-q')).toBe(false);

      expect(redisMock.exists).toHaveBeenCalledWith('agent_runtime_queued_messages:op-q');
      expect(redisMock.get).not.toHaveBeenCalled();
    });
  });

  describe('inline resume envelope', () => {
    it('parks the envelope under the operation TTL', async () => {
      await expect(stateManager.saveInlineResume('op-resume', '{"stepIndex":4}')).resolves.toBe(
        true,
      );

      expect(redisMock.setex).toHaveBeenCalledWith(
        'agent_runtime_inline_resume:op-resume',
        2 * 3600,
        '{"stepIndex":4}',
      );
    });

    it('reads the envelope', async () => {
      redisMock.get.mockResolvedValue('{"stepIndex":4}');
      await expect(stateManager.loadInlineResume('op-resume')).resolves.toBe('{"stepIndex":4}');
    });

    it('clears the envelope only for the current lock owner', async () => {
      // An unconditional DEL lets a worker that lost the lock race delete the
      // newer envelope a live worker just parked, stranding it if it then dies.
      redisMock.eval.mockResolvedValue(1);

      await stateManager.clearInlineResume('op-resume', 'owner-1');

      const [script, keyCount, lockKey, resumeKey, owner] = redisMock.eval.mock.calls[0];
      expect(script).toContain("redis.call('get', KEYS[1]) == ARGV[1]");
      expect(script).toContain("redis.call('del', KEYS[2])");
      expect(keyCount).toBe(2);
      expect(lockKey).toBe('agent_runtime_operation_lock:op-resume');
      expect(resumeKey).toBe('agent_runtime_inline_resume:op-resume');
      expect(owner).toBe('owner-1');
    });

    it('reports a failed park so the caller can fall back to the queue', async () => {
      // Silently swallowing this would inline the next step with no envelope and
      // no queue message behind it — the exact stranding the envelope prevents.
      redisMock.setex.mockRejectedValueOnce(new Error('redis down'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(function () {});

      await expect(stateManager.saveInlineResume('op-resume', '{"stepIndex":4}')).resolves.toBe(
        false,
      );
      errorSpy.mockRestore();
    });

    it('surfaces a read failure instead of reporting no envelope', async () => {
      // "No envelope" means run the delivered step; "could not read the
      // envelope" may mean an operation is mid-loop with nothing queued behind
      // it. Collapsing the two would ACK that delivery as stale and strand it.
      redisMock.get.mockRejectedValue(new Error('redis down'));

      await expect(stateManager.loadInlineResume('op-resume')).rejects.toThrow('redis down');
    });
  });
});
