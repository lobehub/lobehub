import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

import {
  AgentStateManager,
  resetSlimAgentStateCache,
  resetStatePartCache,
} from '../AgentStateManager';
import { splitStateParts, StatePartCache } from '../stateParts';

/** A Redis holding strings and hashes with expiry, recording every command it ran. */
const { fakeRedis } = vi.hoisted(() => {
  const strings = new Map<string, { expiresAt: number; value: string }>();
  const hashes = new Map<string, Record<string, string>>();
  const calls: [string, ...unknown[]][] = [];
  /** Commands whose next queued run in a MULTI replies with an error. */
  const failing = new Set<string>();
  const live = (key: string) => {
    const entry = strings.get(key);
    if (entry && entry.expiresAt <= Date.now()) strings.delete(key);
    return strings.get(key);
  };
  const commands = {
    expire: async (key: string, seconds: number) => {
      const entry = live(key);
      if (entry) entry.expiresAt = Date.now() + seconds * 1000;
      return entry || hashes.has(key) ? 1 : 0;
    },
    get: async (key: string) => live(key)?.value ?? null,
    hget: async (key: string, field: string) => hashes.get(key)?.[field] ?? null,
    hmget: async (key: string, ...fields: string[]) =>
      fields.map((field) => hashes.get(key)?.[field] ?? null),
    hmset: async (key: string, values: Record<string, unknown>) => {
      const hash = hashes.get(key) ?? {};
      for (const [field, value] of Object.entries(values))
        if (value !== undefined) hash[field] = String(value);
      hashes.set(key, hash);
      return 'OK';
    },
    lpush: async () => 1,
    ltrim: async () => 'OK',
    mget: async (...keys: string[]) => keys.map((key) => live(key)?.value ?? null),
    setex: async (key: string, seconds: number, value: string) => {
      strings.set(key, { expiresAt: Date.now() + seconds * 1000, value });
      return 'OK';
    },
  };
  type Name = keyof typeof commands;
  const record =
    (name: Name) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return (commands[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    };
  /** A MULTI or pipeline: like ioredis, a failed command is an error reply, the rest still run. */
  const batch = () => {
    const queued: [Name, () => Promise<unknown>][] = [];
    const pipe: Record<string, unknown> = {
      exec: async () => {
        const results: [Error | null, unknown][] = [];
        for (const [name, run] of queued) {
          if (failing.delete(name)) results.push([new Error(`${name} failed`), null]);
          else results.push([null, await run()]);
        }
        return results;
      },
    };
    for (const name of Object.keys(commands) as Name[])
      pipe[name] = (...args: unknown[]) => {
        queued.push([name, () => record(name)(...args)]);
        return pipe;
      };
    return pipe;
  };
  const fakeRedis = {
    calls,
    hashes,
    failing,
    multi: () => batch(),
    pipeline: () => batch(),
    reset: () => {
      failing.clear();
      strings.clear();
      hashes.clear();
      calls.length = 0;
    },
    strings,
    ...Object.fromEntries((Object.keys(commands) as Name[]).map((name) => [name, record(name)])),
  };
  return { fakeRedis };
});

vi.mock('../redis', () => ({ getAgentRuntimeRedisClient: () => fakeRedis }));
vi.mock('@/server/featureFlags', () => ({ getServerFeatureFlagsStateFromRuntimeConfig: vi.fn() }));

const PART = 'agent_runtime_part:';

/** Part uploads (not renewals) among the commands run since the last reset. */
const partUploads = () =>
  fakeRedis.calls.filter(([name, key]) => name === 'setex' && String(key).startsWith(PART));

const toolSet = {
  enabledToolIds: ['search'],
  manifestMap: { search: { api: [{ name: 'query' }], identifier: 'search' } },
  sourceMap: {},
  tools: [{ function: { name: 'search' } }],
};

const buildState = (overrides: Record<string, unknown> = {}) => ({
  binding: {
    agentDocumentIndex: { rows: [{ title: 'Spec' }], takenAt: '2026-12-08T00:00:00.000Z' },
    device: { id: 'device-1' },
  },
  initialContext: { payload: { message: 'hi', tools: toolSet.tools }, phase: 'user_input' },
  operationToolSet: toolSet,
  origin: { userId: 'user-1' },
  status: 'running',
  stepCount: 1,
  world: { agent: { systemRole: 'You are helpful.' } },
  ...overrides,
});

const setLayout = ({ parts, slim }: { parts: boolean; slim: boolean }) => {
  resetSlimAgentStateCache();
  if (parts) delete process.env.AGENT_RUNTIME_STATE_PARTS;
  else process.env.AGENT_RUNTIME_STATE_PARTS = '0';
  vi.mocked(getServerFeatureFlagsStateFromRuntimeConfig).mockResolvedValue({
    enableSlimAgentState: slim,
  } as any);
};

const storedBlob = (op: string) =>
  JSON.parse(fakeRedis.strings.get(`agent_runtime_state:${op}`)!.value);

const save = (manager: AgentStateManager, op: string, state: object) =>
  manager.saveStepResult(op, { executionTime: 1, newState: state, stepIndex: 1 } as any);

describe('AgentStateManager fixed parts by hash', () => {
  let manager: AgentStateManager;

  beforeEach(() => {
    fakeRedis.reset();
    resetSlimAgentStateCache();
    resetStatePartCache();
    setLayout({ parts: true, slim: true });
    manager = new AgentStateManager();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.AGENT_RUNTIME_STATE_PARTS;
  });

  it('keeps the fixed parts out of the blob and loads them back in another process', async () => {
    await save(manager, 'op-1', buildState());

    const blob = JSON.parse(fakeRedis.strings.get('agent_runtime_state:op-1')!.value);
    expect(Object.keys(blob).sort()).toEqual([
      '__parts',
      '__slim',
      'binding',
      'origin',
      'status',
      'stepCount',
    ]);
    expect(blob.binding).toEqual({ device: { id: 'device-1' } });

    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
  });

  it('writes each part once and only renews it on later saves', async () => {
    await save(manager, 'op-1', buildState());
    expect(partUploads()).toHaveLength(4);
    fakeRedis.calls.length = 0;

    await save(manager, 'op-1', buildState({ stepCount: 2 }));

    expect(partUploads()).toHaveLength(0);
    const partRenewals = fakeRedis.calls.filter(
      ([name, key]) => name === 'expire' && String(key).startsWith(PART),
    );
    // Renewed in the MULTI only: no check before it for parts this process just wrote.
    expect(partRenewals).toHaveLength(4);
  });

  it('does not re-send a part another operation already stored', async () => {
    await save(manager, 'op-1', buildState());
    // A different process runs the second operation of the same agent.
    resetStatePartCache();
    fakeRedis.calls.length = 0;

    await save(
      manager,
      'op-2',
      buildState({ initialContext: { payload: { message: 'again' }, phase: 'user_input' } }),
    );

    // Only the operation-specific initial context is new.
    expect(partUploads()).toHaveLength(1);
    resetStatePartCache();
    expect((await manager.loadAgentState('op-2'))?.operationToolSet).toEqual(toolSet);
  });

  it('writes only the snapshot that was re-pinned', async () => {
    await save(manager, 'op-1', buildState());
    fakeRedis.calls.length = 0;

    await save(
      manager,
      'op-1',
      buildState({
        binding: {
          agentDocumentIndex: { rows: [], takenAt: '2026-12-08T01:00:00.000Z' },
          device: { id: 'device-1' },
        },
      }),
    );

    expect(partUploads()).toHaveLength(1);
  });

  it('loads in the process that saved without reading the parts again', async () => {
    await save(manager, 'op-1', buildState());
    fakeRedis.calls.length = 0;

    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
    // Neither the parts nor the blob: only whether the blob is still the saved one.
    expect(fakeRedis.calls.map(([name]) => name)).toEqual(['hmget']);
  });

  describe('loading a step result back in the process that saved it', () => {
    const names = () => fakeRedis.calls.map(([name]) => name);

    it('reads the blob another process saved since', async () => {
      await save(manager, 'op-1', buildState());
      await new AgentStateManager().saveAgentState(
        'op-1',
        buildState({ status: 'interrupted' }) as any,
      );

      expect(await manager.loadAgentState('op-1')).toMatchObject({ status: 'interrupted' });
    });

    it('reads a blob saved by an instance that writes no revision', async () => {
      await save(manager, 'op-1', buildState());
      const changed = JSON.stringify({ ...storedBlob('op-1'), stepCount: 9 });
      await (fakeRedis as any).setex('agent_runtime_state:op-1', 7200, changed);
      await (fakeRedis as any).hmset('agent_runtime_meta:op-1', {
        lastActiveAt: '2030-01-01T00:00:00Z',
      });

      expect(await manager.loadAgentState('op-1')).toMatchObject({ stepCount: 9 });
    });

    it('reads the stored blob after a save that stored it but failed', async () => {
      await save(manager, 'op-1', buildState());
      fakeRedis.failing.add('hmset');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(save(manager, 'op-1', buildState({ stepCount: 2 }))).rejects.toThrow();

      expect(await manager.loadAgentState('op-1')).toMatchObject({ stepCount: 2 });
    });

    it('hands out a fresh object and holds the blob for one load only', async () => {
      await save(manager, 'op-1', buildState());
      const first = await manager.loadAgentState('op-1');
      (first as any).stepCount = 99;
      fakeRedis.calls.length = 0;

      expect(await manager.loadAgentState('op-1')).toEqual(buildState());
      expect(names()).toEqual(['get']);
    });

    it('holds nothing once the step lock is released', async () => {
      await save(manager, 'op-1', buildState());
      await manager.releaseStepLock('op-1', 1).catch(() => {});
      fakeRedis.calls.length = 0;

      await manager.loadAgentState('op-1');
      expect(names()).toEqual(['get']);
    });
  });

  it('resolves a save with the status it replaced', async () => {
    const running = buildState();
    await expect(save(manager, 'op-1', running)).resolves.toEqual({ previousStatus: undefined });
    await expect(
      manager.saveAgentState('op-1', buildState({ status: 'done' }) as any),
    ).resolves.toEqual({ previousStatus: 'running' });
    await expect(save(manager, 'op-1', running)).resolves.toEqual({ previousStatus: 'done' });
  });

  it('re-uploads a cached part whose key expired', async () => {
    vi.useFakeTimers();
    await save(manager, 'op-1', buildState());
    // Past the key's TTL: Redis dropped every part, the process still caches them.
    vi.advanceTimersByTime(3 * 3600 * 1000);
    fakeRedis.calls.length = 0;

    await save(manager, 'op-2', buildState());

    expect(partUploads()).toHaveLength(4);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-2')).toEqual(buildState());
  });

  it('fails the load when a part is missing', async () => {
    await save(manager, 'op-1', buildState());
    for (const key of fakeRedis.strings.keys())
      if (key.startsWith(PART)) fakeRedis.strings.delete(key);
    resetStatePartCache();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(manager.loadAgentState('op-1')).rejects.toThrow(/is missing/);
  });

  it('re-writes a part Redis dropped after this process confirmed it', async () => {
    await save(manager, 'op-1', buildState());
    // Evicted within the half-TTL window, so the next save only renews it in the MULTI.
    const worldHash = storedBlob('op-1').__parts.world;
    fakeRedis.strings.delete(`${PART}${worldHash}`);
    fakeRedis.calls.length = 0;

    await save(manager, 'op-1', buildState({ stepCount: 2 }));

    expect(partUploads().map(([, key]) => key)).toEqual([`${PART}${worldHash}`]);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState({ stepCount: 2 }));
  });

  it('fails the save before writing the blob when a part upload fails', async () => {
    await save(manager, 'op-1', buildState());
    const previous = fakeRedis.strings.get('agent_runtime_state:op-1')!.value;
    fakeRedis.failing.add('setex');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const next = buildState({
      initialContext: { payload: { message: 'again' }, phase: 'user_input' },
    });
    await expect(save(manager, 'op-1', next)).rejects.toThrow('setex failed');

    // The stored blob is still the previous one, whose parts are all held.
    expect(fakeRedis.strings.get('agent_runtime_state:op-1')!.value).toBe(previous);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
  });

  it('re-writes a dropped part even when another command in the MULTI fails', async () => {
    await save(manager, 'op-1', buildState());
    const worldHash = storedBlob('op-1').__parts.world;
    fakeRedis.strings.delete(`${PART}${worldHash}`);
    fakeRedis.failing.add('hmset');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(save(manager, 'op-1', buildState({ stepCount: 2 }))).rejects.toThrow(
      'hmset failed',
    );

    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState({ stepCount: 2 }));
  });

  it('fails the save when its MULTI is aborted', async () => {
    const multi = fakeRedis.multi;
    fakeRedis.multi = () => ({ ...multi(), exec: async () => null });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(save(manager, 'op-1', buildState())).rejects.toThrow(/aborted/);
    fakeRedis.multi = multi;
  });

  it('ignores a marker key outside the known part paths', async () => {
    await save(manager, 'op-1', buildState());
    const entry = fakeRedis.strings.get('agent_runtime_state:op-1')!;
    const blob = JSON.parse(entry.value);
    blob.__parts['__proto__.polluted'] = blob.__parts.world;
    entry.value = JSON.stringify(blob);
    resetStatePartCache();

    const loaded = await manager.loadAgentState('op-1');

    expect(loaded).toEqual(buildState());
    expect(({} as any).polluted).toBeUndefined();
  });

  it('stores parts through saveAgentState too', async () => {
    await manager.saveAgentState('op-1', buildState() as any);

    expect(Object.keys(storedBlob('op-1').__parts)).toEqual([
      'operationToolSet',
      'world',
      'initialContext',
      'binding.agentDocumentIndex',
    ]);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
  });

  it('round-trips every snapshot path and a binding holding only snapshots', async () => {
    const state = buildState({
      binding: {
        agentDocumentIndex: { rows: [] },
        sandboxContext: { facts: ['cwd'] },
        skillIndex: { rows: [{ name: 'pdf' }] },
      },
    });
    await save(manager, 'op-1', state);

    expect(storedBlob('op-1').binding).toEqual({});
    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(state);
  });

  it('stores parts by hash without slimming while the slim flag is off', async () => {
    setLayout({ parts: true, slim: false });
    await save(manager, 'op-1', buildState());

    const blob = storedBlob('op-1');
    expect(blob.__parts).toBeDefined();
    expect(blob.__slim).toBeUndefined();
    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
  });

  it('keeps the parts inline but slims under the AGENT_RUNTIME_STATE_PARTS=0 kill switch', async () => {
    setLayout({ parts: false, slim: true });
    await save(manager, 'op-1', buildState());

    const blob = storedBlob('op-1');
    expect(blob.__parts).toBeUndefined();
    expect(blob.__slim).toBeDefined();
    expect(fakeRedis.strings.has('agent_runtime_toolset:op-1')).toBe(true);
    expect(partUploads()).toHaveLength(0);
  });

  it('stores parts by hash even when the flags cannot be read', async () => {
    vi.mocked(getServerFeatureFlagsStateFromRuntimeConfig).mockRejectedValue(new Error('down'));
    await save(manager, 'op-1', buildState());

    const blob = storedBlob('op-1');
    expect(blob.__parts).toBeDefined();
    expect(blob.__slim).toBeUndefined();
  });

  it.each([
    ['on to off', true, false],
    ['off to on', false, true],
  ])('loads an operation whose parts layout flipped %s between steps', async (_, first, second) => {
    setLayout({ parts: first, slim: true });
    await save(manager, 'op-1', buildState());
    // The next step runs in another process on the loaded state.
    resetStatePartCache();
    const loaded = (await manager.loadAgentState('op-1')) as unknown as Record<string, unknown>;
    setLayout({ parts: second, slim: true });
    await save(manager, 'op-1', { ...loaded, stepCount: 2 });

    resetStatePartCache();
    expect(await manager.loadAgentState('op-1')).toEqual(buildState({ stepCount: 2 }));
  });

  it('loads a blob saved in the legacy layout', async () => {
    setLayout({ parts: false, slim: false });
    await save(manager, 'op-1', buildState());
    setLayout({ parts: true, slim: true });
    resetStatePartCache();

    expect(await manager.loadAgentState('op-1')).toEqual(buildState());
  });
});

describe('splitStateParts', () => {
  it('leaves the input state untouched', () => {
    const state = buildState();
    const before = structuredClone(state);

    const { blob } = splitStateParts(state);

    expect(state).toEqual(before);
    expect(blob.binding).toEqual({ device: { id: 'device-1' } });
  });
});

describe('StatePartCache', () => {
  it('evicts the least recently used parts past its size bound', () => {
    const cache = new StatePartCache(10);
    cache.remember('a', '1234');
    cache.remember('b', '1234');
    cache.get('a');
    cache.remember('c', '1234');

    expect(cache.get('a')).toBe('1234');
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBe('1234');
  });

  it('keeps a single part larger than the bound until the next insert', () => {
    const cache = new StatePartCache(4);
    cache.remember('big', '123456');
    expect(cache.get('big')).toBe('123456');

    cache.remember('small', '1');
    expect(cache.get('big')).toBeUndefined();
    expect(cache.get('small')).toBe('1');
  });

  it('keeps when a part was confirmed across a later read', () => {
    const cache = new StatePartCache(100);
    cache.confirm('a', 'x', 42);
    cache.remember('a', 'x');
    expect(cache.confirmedAt('a')).toBe(42);
    expect(cache.confirmedAt('unknown')).toBe(0);
  });
});

describe('AgentStateManager operation metadata', () => {
  beforeEach(() => {
    fakeRedis.reset();
  });

  it('reads named fields, so a legacy agentConfig is never downloaded or returned', async () => {
    const manager = new AgentStateManager();
    await manager.createOperationMetadata('op-1', { userId: 'user-1', workspaceId: 'ws-1' });
    fakeRedis.hashes.get('agent_runtime_meta:op-1')!.agentConfig = JSON.stringify({ big: true });
    fakeRedis.calls.length = 0;

    const metadata = await manager.getOperationMetadata('op-1');

    expect(metadata).toMatchObject({ status: 'idle', userId: 'user-1', workspaceId: 'ws-1' });
    expect(metadata).not.toHaveProperty('agentConfig');
    expect(fakeRedis.calls[0][0]).toBe('hmget');
    expect(fakeRedis.calls[0]).not.toContain('agentConfig');
  });

  it('returns null for an operation without metadata', async () => {
    expect(await new AgentStateManager().getOperationMetadata('missing')).toBeNull();
  });

  it('rethrows a failed read only when asked, so it is not mistaken for a missing operation', async () => {
    const manager = new AgentStateManager();
    const redis = (manager as unknown as { redis: { hmget: () => Promise<unknown> } }).redis;
    vi.spyOn(redis, 'hmget').mockRejectedValue(new Error('redis down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await manager.getOperationMetadata('op-1')).toBeNull();
    await expect(manager.getOperationMetadata('op-1', { throwOnError: true })).rejects.toThrow(
      'redis down',
    );
  });
});
