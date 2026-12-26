import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

import {
  AgentStateManager,
  resetCrossSlotClientCache,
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
    del: async (...keys: string[]) => {
      let removed = 0;
      for (const key of keys) {
        if (strings.delete(key)) removed++;
        if (hashes.delete(key)) removed++;
      }
      return removed;
    },
    eval: async (script: string, _numkeys: number, ...args: unknown[]) => {
      if (script.includes('stateRevision') && script.includes('hmset')) {
        const [metaKey, expectedRev, expectedAt, _ttlSeconds, ...kv] = args as string[];
        const hash = hashes.get(metaKey) ?? {};
        if (
          (hash.stateRevision ?? '') !== expectedRev ||
          (hash.lastActiveAt ?? '') !== expectedAt
        ) {
          return null;
        }
        const prevStatus = hash.status ?? null;
        for (let i = 0; i < kv.length; i += 2) hash[kv[i]] = String(kv[i + 1]);
        hashes.set(metaKey, hash);
        return [prevStatus];
      }
      if (script.includes("redis.call('del', KEYS[1])") && !script.includes('KEYS[2]')) {
        const [key, owner] = args as [string, string];
        if (live(key)?.value === owner) {
          strings.delete(key);
          return 1;
        }
        return 0;
      }
      return 1;
    },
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
    set: async (key: string, value: string, ...args: unknown[]) => {
      const isNx = args.includes('NX');
      if (isNx && live(key)) return null;
      const pxIndex = args.indexOf('PX');
      const expiresAt =
        pxIndex >= 0 ? Date.now() + Number(args[pxIndex + 1]) : Number.POSITIVE_INFINITY;
      strings.set(key, { expiresAt, value });
      return 'OK';
    },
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
    ...(Object.fromEntries(
      (Object.keys(commands) as Name[]).map((name) => [name, record(name)]),
    ) as typeof commands),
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

describe('Redis Cluster compatibility', () => {
  const crossSlotError = () => new Error("CROSSSLOT Keys in request don't hash to the same slot");
  const execAbortCrossSlot = () =>
    Object.assign(new Error('EXECABORT Transaction discarded because of previous errors.'), {
      previousErrors: [crossSlotError()],
    });

  /** Simulate a cluster rejecting any multi-key MULTI while recording per-batch key groups. */
  const installClusterMulti = (makeError = crossSlotError) => {
    const multiKeyGroups: string[][] = [];
    const origMulti = fakeRedis.multi;
    vi.spyOn(fakeRedis, 'multi').mockImplementation(() => {
      const m = origMulti();
      const keys = new Set<string>();
      const wrap = (name: string) => {
        const orig = m[name] as (...args: unknown[]) => unknown;
        m[name] = (...args: unknown[]) => {
          if (typeof args[0] === 'string') keys.add(args[0]);
          return orig(...args);
        };
      };
      for (const name of ['expire', 'hget', 'hmset', 'lpush', 'ltrim', 'setex']) wrap(name);
      const origExec = m.exec as () => Promise<[Error | null, unknown][] | null>;
      m.exec = async () => {
        multiKeyGroups.push([...keys]);
        if (keys.size > 1) throw makeError();
        return origExec.call(m);
      };
      return m;
    });
    return multiKeyGroups;
  };

  beforeEach(() => {
    fakeRedis.reset();
    resetCrossSlotClientCache();
    resetSlimAgentStateCache();
    resetStatePartCache();
    setLayout({ parts: true, slim: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.AGENT_RUNTIME_STATE_PARTS;
  });

  it('reads unseen parts via pipelined single-key GETs without calling MGET and propagates errors', async () => {
    const manager = new AgentStateManager();
    await manager.saveAgentState('op-cluster-get', buildState() as any);
    resetStatePartCache();
    fakeRedis.calls.length = 0;

    const mgetSpy = vi.spyOn(fakeRedis, 'mget' as any);
    expect(await manager.loadAgentState('op-cluster-get')).toEqual(buildState());
    expect(mgetSpy).not.toHaveBeenCalled();
    expect(
      fakeRedis.calls.filter(([name, key]) => name === 'get' && String(key).startsWith(PART)),
    ).toHaveLength(4);

    resetStatePartCache();
    fakeRedis.failing.add('get');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(manager.loadAgentState('op-cluster-get')).rejects.toThrow('get failed');
  });

  it('renews part TTLs before the save lock on cluster fallback and re-writes evicted parts', async () => {
    const manager = new AgentStateManager();
    const multiKeys = installClusterMulti();
    await save(manager, 'op-cluster-renew', buildState());
    // After the initial failed MULTI latches the client, cluster saves skip MULTI entirely.
    expect(multiKeys).toHaveLength(1);

    const worldHash = storedBlob('op-cluster-renew').__parts.world;
    fakeRedis.strings.delete(`${PART}${worldHash}`);
    vi.spyOn(fakeRedis, 'eval').mockRejectedValueOnce(new Error('meta eval failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(save(manager, 'op-cluster-renew', buildState({ stepCount: 2 }))).rejects.toThrow(
      'meta eval failed',
    );
    expect(multiKeys).toHaveLength(1);
    expect(fakeRedis.strings.has('agent_runtime_save_lock:op-cluster-renew')).toBe(false);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-cluster-renew')).toEqual(buildState({ stepCount: 2 }));
  });

  it('does not retry LPUSH when multi.exec resolves with a CROSSSLOT error reply', async () => {
    const manager = new AgentStateManager();
    const origMulti = fakeRedis.multi;
    const multiSpy = vi.spyOn(fakeRedis, 'multi').mockImplementationOnce(() => {
      const m = origMulti();
      const origExec = m.exec as () => Promise<[Error | null, unknown][]>;
      m.exec = async () => {
        await origExec.call(m);
        return [
          [null, 1],
          [crossSlotError(), null],
        ];
      };
      return m;
    });
    const pipeSpy = vi.spyOn(fakeRedis, 'pipeline');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(save(manager, 'op-resolved-crossslot', buildState())).rejects.toThrow(/CROSSSLOT/);
    expect(fakeRedis.calls.filter(([name]) => name === 'lpush')).toHaveLength(1);
    // Only prepareSave's renewal + upload pipelines ran; no fallback body pipeline replayed.
    expect(pipeSpy).toHaveBeenCalledTimes(2);
    // Resolved CROSSSLOT reply still latches the client for subsequent saves without calling MULTI.
    multiSpy.mockClear();
    await expect(
      manager.saveAgentState('op-resolved-crossslot', buildState({ status: 'done' }) as any),
    ).resolves.toEqual({ previousStatus: 'running' });
    expect(multiSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['ReplyError', crossSlotError],
    ['ExecAbortError', execAbortCrossSlot],
  ])(
    'falls back cleanly in saveAgentState on %s with save lock and fenced metadata EVAL',
    async (_, makeError) => {
      const manager = new AgentStateManager();
      const multiKeys = installClusterMulti(makeError);

      await expect(manager.saveAgentState('op-cluster-save', buildState() as any)).resolves.toEqual(
        { previousStatus: undefined },
      );
      expect(multiKeys).toHaveLength(1);
      await expect(
        manager.saveAgentState('op-cluster-save', buildState({ status: 'done' }) as any),
      ).resolves.toEqual({ previousStatus: 'running' });

      // Once cached as cross-slot, subsequent saves skip MULTI and use fenced single-key EVAL.
      expect(multiKeys).toHaveLength(1);
      const fenceEvalCalls = fakeRedis.calls.filter(
        ([name, script, keyCount, key]) =>
          name === 'eval' &&
          String(script).includes('stateRevision') &&
          keyCount === 1 &&
          key === 'agent_runtime_meta:op-cluster-save',
      );
      expect(fenceEvalCalls).toHaveLength(2);
      const luaScript = String(fenceEvalCalls[0][1]);
      expect(luaScript).toContain(
        "local curRev = redis.call('hget', KEYS[1], 'stateRevision') or ''",
      );
      expect(luaScript).toContain(
        "local curAt = redis.call('hget', KEYS[1], 'lastActiveAt') or ''",
      );
      expect(luaScript).toContain('if curRev ~= ARGV[1] or curAt ~= ARGV[2] then return nil end');
      expect(luaScript).toContain("redis.call('hmset', KEYS[1], unpack(ARGV, 4))");
      expect(luaScript).toContain("redis.call('expire', KEYS[1], ARGV[3])");
      expect(luaScript).toContain('return {prevStatus or false}');
      resetStatePartCache();
      expect(await manager.loadAgentState('op-cluster-save')).toEqual(
        buildState({ status: 'done' }),
      );
    },
  );

  it('falls back once in saveStepResult, keeps savedBlobs accurate, and skips meta when body fails', async () => {
    const manager = new AgentStateManager();
    const multiKeys = installClusterMulti();

    await expect(save(manager, 'op-cluster-step', buildState())).resolves.toEqual({
      previousStatus: undefined,
    });
    fakeRedis.calls.length = 0;

    await expect(
      save(manager, 'op-cluster-step', buildState({ status: 'done', stepCount: 2 })),
    ).resolves.toEqual({ previousStatus: 'running' });

    // Once cached as cross-slot, step 2 skips combined MULTI and commits metadata with EVAL.
    expect(multiKeys).toHaveLength(1);
    expect(
      fakeRedis.calls.filter(
        ([name, script, keyCount, key]) =>
          name === 'eval' &&
          String(script).includes('stateRevision') &&
          keyCount === 1 &&
          key === 'agent_runtime_meta:op-cluster-step',
      ),
    ).toHaveLength(1);
    // LPUSH runs only once on the body pipeline, never twice.
    expect(fakeRedis.calls.filter(([name]) => name === 'lpush')).toHaveLength(1);
    fakeRedis.calls.length = 0;
    expect(await manager.loadAgentState('op-cluster-step')).toEqual(
      buildState({ status: 'done', stepCount: 2 }),
    );
    expect(fakeRedis.calls.map(([name]) => name)).toEqual(['hmget']);

    // If the body pipeline fails, neither MULTI nor fenced meta EVAL runs, save lock is released,
    // and evicted parts were already re-written before body write.
    const worldHash = storedBlob('op-cluster-step').__parts.world;
    fakeRedis.strings.delete(`${PART}${worldHash}`);
    const evalsBefore = fakeRedis.calls.filter(
      ([name, script]) => name === 'eval' && String(script).includes('stateRevision'),
    ).length;
    const origPipeline = fakeRedis.pipeline;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementation(() => {
      const pipe = origPipeline();
      let hasStateWrite = false;
      const origSetex = pipe.setex as (...args: unknown[]) => unknown;
      pipe.setex = (...args: unknown[]) => {
        if (args[0] === 'agent_runtime_state:op-cluster-step') hasStateWrite = true;
        return origSetex(...args);
      };
      const origExec = pipe.exec as () => Promise<[Error | null, unknown][] | null>;
      pipe.exec = async () => {
        if (hasStateWrite) throw new Error('body write failed');
        return origExec.call(pipe);
      };
      return pipe;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(save(manager, 'op-cluster-step', buildState({ stepCount: 3 }))).rejects.toThrow(
      'body write failed',
    );
    const evalsAfter = fakeRedis.calls.filter(
      ([name, script]) => name === 'eval' && String(script).includes('stateRevision'),
    ).length;
    expect(evalsAfter - evalsBefore).toBe(0);
    expect(fakeRedis.strings.has('agent_runtime_save_lock:op-cluster-step')).toBe(false);
    expect(fakeRedis.strings.has(`${PART}${worldHash}`)).toBe(true);
  });

  it('supports the legacy layout (AGENT_RUNTIME_STATE_PARTS=0) on Redis Cluster', async () => {
    setLayout({ parts: false, slim: false });
    const manager = new AgentStateManager();
    installClusterMulti();

    await expect(manager.saveAgentState('op-cluster-legacy', buildState() as any)).resolves.toEqual(
      { previousStatus: undefined },
    );
    await expect(
      save(manager, 'op-cluster-legacy', buildState({ status: 'done', stepCount: 2 })),
    ).resolves.toEqual({ previousStatus: 'running' });

    expect(fakeRedis.strings.has('agent_runtime_toolset:op-cluster-legacy')).toBe(true);
    expect(await manager.loadAgentState('op-cluster-legacy')).toEqual(
      buildState({ status: 'done', stepCount: 2 }),
    );
  });

  it('deletes all 7 operation keys via single-key pipelined DELs', async () => {
    const manager = new AgentStateManager();
    const keys = [
      'agent_runtime_state:op-cluster-del',
      'agent_runtime_toolset:op-cluster-del',
      'agent_runtime_steps:op-cluster-del',
      'agent_runtime_meta:op-cluster-del',
      'agent_runtime_interrupt:op-cluster-del',
      'agent_runtime_queued_messages:op-cluster-del',
      'agent_runtime_inline_resume:op-cluster-del',
    ];
    for (const key of keys)
      fakeRedis.strings.set(key, { expiresAt: Date.now() + 60_000, value: '1' });
    fakeRedis.calls.length = 0;

    await manager.deleteAgentOperation('op-cluster-del');

    const delCalls = fakeRedis.calls.filter(([name]) => name === 'del');
    expect(delCalls).toHaveLength(7);
    for (const [, ...args] of delCalls) expect(args).toHaveLength(1);
    for (const key of keys) expect(fakeRedis.strings.has(key)).toBe(false);
  });

  it('skips clearInlineResume silently on CROSSSLOT and logs other errors', async () => {
    const manager = new AgentStateManager();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const getSpy = vi.spyOn(fakeRedis, 'get' as any);
    const delSpy = vi.spyOn(fakeRedis, 'del' as any);
    const evalSpy = vi.spyOn(fakeRedis, 'eval' as any);

    evalSpy.mockRejectedValueOnce(crossSlotError());
    await manager.clearInlineResume('op-cluster-resume', 'owner-1');
    // Cached cross-slot client skips subsequent doomed EVALs without calling Redis again.
    await manager.clearInlineResume('op-cluster-resume', 'owner-1');
    expect(evalSpy).toHaveBeenCalledTimes(1);

    resetCrossSlotClientCache();
    evalSpy.mockRejectedValueOnce(execAbortCrossSlot());
    await manager.clearInlineResume('op-cluster-resume', 'owner-1');
    expect(evalSpy).toHaveBeenCalledTimes(2);

    expect(getSpy).not.toHaveBeenCalled();
    expect(delSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    resetCrossSlotClientCache();
    evalSpy.mockRejectedValueOnce(new Error('connection reset'));
    await manager.clearInlineResume('op-cluster-resume', 'owner-1');
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('surfaces part renewal rejection, abort, and EXPIRE errors without advancing blob TTL or re-uploading', async () => {
    const manager = new AgentStateManager();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    installClusterMulti();
    // Latch cluster client and confirm all parts so later saves hit renewParts directly.
    await manager.saveAgentState('op-renew-seed', buildState() as any);
    const origPipeline = fakeRedis.pipeline;
    const stateBefore = fakeRedis.strings.get('agent_runtime_state:op-renew-seed')!.expiresAt;

    fakeRedis.calls.length = 0;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementationOnce(() => ({
      ...origPipeline(),
      exec: async () => {
        throw new Error('renew down');
      },
    }));
    await expect(manager.saveAgentState('op-renew-reject', buildState() as any)).rejects.toThrow(
      'renew down',
    );
    expect(fakeRedis.strings.has('agent_runtime_state:op-renew-reject')).toBe(false);

    vi.spyOn(fakeRedis, 'pipeline').mockImplementationOnce(() => ({
      ...origPipeline(),
      exec: async () => null,
    }));
    await expect(manager.saveAgentState('op-renew-abort', buildState() as any)).rejects.toThrow(
      /part renewal was aborted/,
    );
    expect(fakeRedis.strings.has('agent_runtime_state:op-renew-abort')).toBe(false);

    fakeRedis.calls.length = 0;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementationOnce(() => ({
      ...origPipeline(),
      exec: async () => [[new Error('expire denied'), null]],
    }));
    await expect(manager.saveAgentState('op-renew-seed', buildState() as any)).rejects.toThrow(
      'expire denied',
    );
    expect(partUploads()).toHaveLength(0);
    expect(fakeRedis.strings.get('agent_runtime_state:op-renew-seed')!.expiresAt).toBe(stateBefore);

    vi.spyOn(fakeRedis, 'eval').mockResolvedValueOnce(null);
    await expect(manager.saveAgentState('op-meta-conflict', buildState() as any)).rejects.toThrow(
      /conflicted with a concurrent update/,
    );

    resetCrossSlotClientCache();
    const origMulti = fakeRedis.multi;
    const multiAbortSpy = vi.spyOn(fakeRedis, 'multi').mockImplementationOnce(() => ({
      ...origMulti(),
      exec: async () => null,
    }));
    await expect(manager.saveAgentState('op-multi-abort', buildState() as any)).rejects.toThrow(
      /save transaction was aborted/,
    );
    multiAbortSpy.mockRestore();
  });

  it('preserves the original standalone save error when re-writing evicted parts also fails', async () => {
    const manager = new AgentStateManager();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await manager.saveAgentState('op-mask-test', buildState() as any);
    const worldHash = storedBlob('op-mask-test').__parts.world;
    fakeRedis.strings.delete(`${PART}${worldHash}`);
    fakeRedis.failing.add('hmset');
    const origPipeline = fakeRedis.pipeline;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementationOnce(() => ({
      ...origPipeline(),
      exec: async () => {
        throw new Error('rewrite failed');
      },
    }));

    await expect(
      manager.saveAgentState('op-mask-test', buildState({ stepCount: 2 }) as any),
    ).rejects.toThrow('hmset failed');
  });

  it('aborts before body write when the cross-slot save lock is within its send margin', async () => {
    vi.useFakeTimers();
    try {
      const manager = new AgentStateManager();
      installClusterMulti();
      await manager.saveAgentState('op-lock-margin', buildState() as any);

      const origHmget = fakeRedis.hmget;
      vi.spyOn(fakeRedis, 'hmget').mockImplementationOnce(async (...args) => {
        // Stall 4.2s after acquiring the 5s lock, inside the 1s send margin.
        vi.advanceTimersByTime(4200);
        return origHmget(...args);
      });
      fakeRedis.calls.length = 0;
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(
        manager.saveAgentState('op-lock-margin', buildState({ stepCount: 2 }) as any),
      ).rejects.toThrow('Agent state save lock expired before write');
      expect(
        fakeRedis.calls.some(
          ([name, key]) => name === 'setex' && key === 'agent_runtime_state:op-lock-margin',
        ),
      ).toBe(false);
      expect(fakeRedis.strings.has('agent_runtime_save_lock:op-lock-margin')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent cross-slot saves so blob, metadata, and savedBlobs stay aligned', async () => {
    const manager = new AgentStateManager();
    installClusterMulti();
    await manager.saveAgentState('op-cluster-race', buildState() as any);

    let releaseBody!: () => void;
    let bodyPaused!: () => void;
    const paused = new Promise<void>((resolve) => {
      bodyPaused = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseBody = resolve;
    });
    const origPipeline = fakeRedis.pipeline;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementation(() => {
      const pipe = origPipeline();
      let hasStateWrite = false;
      const origSetex = pipe.setex as (...args: unknown[]) => unknown;
      pipe.setex = (...args: unknown[]) => {
        if (args[0] === 'agent_runtime_state:op-cluster-race') hasStateWrite = true;
        return origSetex(...args);
      };
      const origExec = pipe.exec as () => Promise<[Error | null, unknown][] | null>;
      pipe.exec = async () => {
        if (hasStateWrite) {
          bodyPaused();
          await gate;
        }
        return origExec.call(pipe);
      };
      return pipe;
    });

    const writerA = save(manager, 'op-cluster-race', buildState({ status: 'done', stepCount: 2 }));
    await paused;
    const writerB = manager.saveAgentState(
      'op-cluster-race',
      buildState({ status: 'interrupted', stepCount: 2 }) as any,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fakeRedis.hashes.get('agent_runtime_meta:op-cluster-race')?.status).toBe('running');

    vi.restoreAllMocks();
    releaseBody();
    await Promise.all([writerA, writerB]);

    const loadedStatus = await manager.loadAgentStatus('op-cluster-race');
    const loadedState = await manager.loadAgentState('op-cluster-race');
    expect(loadedState?.status).toBe(loadedStatus);
    expect(loadedStatus).toBe('interrupted');
    expect(fakeRedis.strings.has('agent_runtime_save_lock:op-cluster-race')).toBe(false);
  });

  it('rejects a stalled cross-slot metadata commit and keeps savedBlobs clean (body remains unfenced without hash tags)', async () => {
    const manager = new AgentStateManager();
    installClusterMulti();
    await manager.saveAgentState('op-cluster-fence', buildState() as any);

    const origPipeline = fakeRedis.pipeline;
    vi.spyOn(fakeRedis, 'pipeline').mockImplementation(() => {
      const pipe = origPipeline();
      let hasStateWrite = false;
      const origSetex = pipe.setex as (...args: unknown[]) => unknown;
      pipe.setex = (...args: unknown[]) => {
        if (args[0] === 'agent_runtime_state:op-cluster-fence') hasStateWrite = true;
        return origSetex(...args);
      };
      const origExec = pipe.exec as () => Promise<[Error | null, unknown][] | null>;
      pipe.exec = async () => {
        const res = await origExec.call(pipe);
        if (hasStateWrite) {
          // Simulate writer A stalling past lock expiry while writer B advances metadata.
          fakeRedis.hashes.set('agent_runtime_meta:op-cluster-fence', {
            lastActiveAt: '2026-12-26T00:00:00.000Z',
            stateRevision: 'rev-from-b',
            status: 'interrupted',
            totalCost: '0',
            totalSteps: '2',
          });
        }
        return res;
      };
      return pipe;
    });

    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      save(manager, 'op-cluster-fence', buildState({ status: 'done', stepCount: 2 })),
    ).rejects.toThrow(/conflicted with a concurrent update/);
    expect(fakeRedis.hashes.get('agent_runtime_meta:op-cluster-fence')).toMatchObject({
      stateRevision: 'rev-from-b',
      status: 'interrupted',
    });
    // Stalled writer must not overwrite metadata or populate savedBlobs with its rejected state.
    // Note: without {operationId} hash tags, a post-margin stall leaves stateKey holding writer A's blob.
    expect(await manager.loadAgentStatus('op-cluster-fence')).toBe('interrupted');
    fakeRedis.calls.length = 0;
    const afterConflict = await manager.loadAgentState('op-cluster-fence');
    expect(afterConflict?.status).toBe('done');
    expect(fakeRedis.calls.some(([name]) => name === 'hmget')).toBe(false);
  });

  it('times out cleanly when the cross-slot save lock stays held', async () => {
    vi.useFakeTimers();
    try {
      const manager = new AgentStateManager();
      installClusterMulti();
      await manager.saveAgentState('op-cluster-timeout', buildState() as any);

      fakeRedis.strings.set('agent_runtime_save_lock:op-cluster-timeout', {
        expiresAt: Date.now() + 60_000,
        value: 'other-owner',
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const promise = manager.saveAgentState('op-cluster-timeout', buildState() as any);
      const assertion = expect(promise).rejects.toThrow(
        'Timed out waiting for agent state save lock',
      );
      await vi.advanceTimersByTimeAsync(6500);
      await assertion;
      expect(fakeRedis.strings.get('agent_runtime_save_lock:op-cluster-timeout')?.value).toBe(
        'other-owner',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps shared part TTL strictly beyond the blob TTL across all write and renewal paths', async () => {
    vi.useFakeTimers();
    try {
      const manager = new AgentStateManager();
      const assertGrace = (op: string, worldHash: string) => {
        const stateExpiry = fakeRedis.strings.get(`agent_runtime_state:${op}`)!.expiresAt;
        const partExpiry = fakeRedis.strings.get(`${PART}${worldHash}`)!.expiresAt;
        expect(partExpiry - stateExpiry).toBe(300_000);
        const partTtls = fakeRedis.calls
          .filter(
            ([name, key]) =>
              (name === 'expire' || name === 'setex') && String(key).startsWith(PART),
          )
          .map(([, , ttl]) => ttl);
        expect(partTtls.length).toBeGreaterThan(0);
        expect(partTtls.every((ttl) => ttl === 7500)).toBe(true);
        fakeRedis.calls.length = 0;
      };

      await manager.saveAgentState('op-part-ttl', buildState() as any);
      const worldHash = storedBlob('op-part-ttl').__parts.world;
      assertGrace('op-part-ttl', worldHash);

      vi.advanceTimersByTime(60_000);
      await manager.saveAgentState('op-part-ttl', buildState({ stepCount: 2 }) as any);
      assertGrace('op-part-ttl', worldHash);

      // Past half-TTL (1h+): enters prepareSave's EXPIRE pipeline and still rechecks in MULTI.
      vi.advanceTimersByTime(3_601_000);
      await manager.saveAgentState('op-part-ttl', buildState({ stepCount: 3 }) as any);
      assertGrace('op-part-ttl', worldHash);

      installClusterMulti();
      await manager.saveAgentState('op-part-ttl-cluster', buildState() as any);
      assertGrace('op-part-ttl-cluster', worldHash);
      vi.advanceTimersByTime(60_000);
      await manager.saveAgentState('op-part-ttl-cluster', buildState({ stepCount: 2 }) as any);
      assertGrace('op-part-ttl-cluster', worldHash);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-writes a freshly prepared part evicted before the standalone save MULTI runs', async () => {
    const manager = new AgentStateManager();
    const origMulti = fakeRedis.multi;
    vi.spyOn(fakeRedis, 'multi').mockImplementationOnce(() => {
      const m = origMulti();
      const origExec = m.exec as () => Promise<[Error | null, unknown][]>;
      m.exec = async () => {
        const worldHash = [...fakeRedis.strings.keys()].find((k) => k.startsWith(PART))!;
        fakeRedis.strings.delete(worldHash);
        return origExec.call(m);
      };
      return m;
    });

    await manager.saveAgentState('op-fresh-evict', buildState() as any);
    resetStatePartCache();
    expect(await manager.loadAgentState('op-fresh-evict')).toEqual(buildState());
  });
});
