import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GATEWAY_RUN_MAX_AGE_MS,
  GATEWAY_RUN_MAX_ATTEMPTS,
  GatewayRunSettlement,
  type GatewayRunSettlementDeps,
} from '../gatewayRunSettlement';

vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const auth = { serverUrl: 'https://s.test', token: 't' };
const run = { agentType: 'codex', operationId: 'op-1', pid: 4242, topicId: 'tpc-1' };

let storageDir: string;

beforeEach(() => {
  storageDir = mkdtempSync(path.join(tmpdir(), 'gateway-runs-'));
});

afterEach(() => {
  rmSync(storageDir, { force: true, recursive: true });
  vi.unstubAllGlobals();
});

const create = (overrides: Partial<GatewayRunSettlementDeps> = {}) => {
  const interrupt = vi.fn().mockResolvedValue({ deviceCancellationConfirmed: true, success: true });
  const settlement = new GatewayRunSettlement({
    getServerAuth: async () => auth,
    getStorageDir: () => storageDir,
    interrupt,
    isAlive: () => false,
    platformTasks: new Map(),
    ...overrides,
  });
  return { interrupt: (overrides.interrupt as typeof interrupt) ?? interrupt, settlement };
};

describe('GatewayRunSettlement', () => {
  it('records local CLI runs only, since the server confirms only their exit', () => {
    const { settlement } = create();

    settlement.spawned(run);
    settlement.spawned({ ...run, agentType: 'openclaw', operationId: 'op-ext' });

    expect(settlement.list()).toEqual([
      expect.objectContaining({ operationId: 'op-1', pid: 4242, topicId: 'tpc-1' }),
    ]);
  });

  it.each([
    ['finished', 0, null],
    ['failed', 1, null],
  ] as const)('forgets a run that %s on its own', async (_label, code, signal) => {
    const { interrupt, settlement } = create();
    settlement.spawned(run);

    settlement.exited('op-1', 4242, code, signal);
    await settlement.sweep();

    expect(settlement.list()).toEqual([]);
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('forgets a run the server asked to stop: that stop settles it', async () => {
    const { interrupt, settlement } = create();
    settlement.spawned(run);

    settlement.stopRequested('op-1');
    settlement.exited('op-1', 4242, 130, null);
    await settlement.sweep();

    expect(settlement.list()).toEqual([]);
    expect(interrupt).not.toHaveBeenCalled();
  });

  it.each([
    ['caught SIGTERM (a quit or update)', 143, null],
    ['caught SIGINT', 130, null],
    ['was killed', null, 'SIGKILL'],
  ] as const)(
    'stops a run whose wrapper %s on the server right away',
    async (_label, code, signal) => {
      const { interrupt, settlement } = create();
      settlement.spawned(run);

      settlement.exited('op-1', 4242, code, signal);
      await settlement.sweep();

      expect(interrupt).toHaveBeenCalledWith(expect.objectContaining(run), auth);
      expect(settlement.list()).toEqual([]);
    },
  );

  it('stops the runs a previous app process left behind on the next connection', async () => {
    // The quit killed the wrapper before its exit could be recorded.
    create().settlement.spawned({ ...run, workspaceId: 'ws-1' });

    const { interrupt, settlement } = create();
    expect(await settlement.sweep()).toBe(1);

    expect(interrupt).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', topicId: 'tpc-1', workspaceId: 'ws-1' }),
      auth,
    );
    expect(settlement.list()).toEqual([]);
  });

  it('leaves a run alone while this process tracks it or its process group lives', async () => {
    const tracked = create({ platformTasks: new Map([['op-1', {}]]) });
    tracked.settlement.spawned(run);
    await tracked.settlement.sweep();
    expect(tracked.interrupt).not.toHaveBeenCalled();

    const alive = create({ isAlive: (pid) => pid === 4242 });
    await alive.settlement.sweep();
    expect(alive.interrupt).not.toHaveBeenCalled();
    expect(alive.settlement.list()).toHaveLength(1);
  });

  it('ignores a stale exit once a newer wrapper took over the operation', async () => {
    const { interrupt, settlement } = create();
    settlement.spawned(run);
    settlement.spawned({ ...run, pid: 5151 });

    settlement.exited('op-1', 4242, null, 'SIGKILL');
    settlement.exited('op-1', 4242, 0, null);

    expect(interrupt).not.toHaveBeenCalled();
    expect(settlement.list()).toEqual([expect.objectContaining({ pid: 5151 })]);
  });

  it('retries an unconfirmed stop on later connections, then gives up', async () => {
    const interrupt = vi.fn().mockResolvedValue({ deviceCancellationConfirmed: false });
    const { settlement } = create({ interrupt });
    settlement.spawned(run);

    await settlement.sweep();
    expect(settlement.list()).toEqual([expect.objectContaining({ attempts: 1 })]);

    for (let i = 1; i < GATEWAY_RUN_MAX_ATTEMPTS; i += 1) await settlement.sweep();
    expect(interrupt).toHaveBeenCalledTimes(GATEWAY_RUN_MAX_ATTEMPTS);
    expect(settlement.list()).toEqual([]);
  });

  it('keeps a run whose stop failed for the next connection', async () => {
    const interrupt = vi.fn().mockRejectedValue(new Error('HTTP 502'));
    const { settlement } = create({ interrupt });
    settlement.spawned(run);

    expect(await settlement.sweep()).toBe(0);
    expect(settlement.list()).toEqual([expect.objectContaining({ attempts: 1 })]);
  });

  it('waits for a sign-in instead of spending an attempt', async () => {
    const { interrupt, settlement } = create({ getServerAuth: async () => null });
    settlement.spawned(run);

    await settlement.sweep();

    expect(interrupt).not.toHaveBeenCalled();
    expect(settlement.list()).toEqual([expect.not.objectContaining({ attempts: 1 })]);
  });

  it('drops a run the server silence sweep has long retired', async () => {
    let now = Date.parse('2026-12-14T00:00:00Z');
    const { interrupt, settlement } = create({ now: () => now });
    settlement.spawned(run);

    now += GATEWAY_RUN_MAX_AGE_MS + 1;
    await settlement.sweep();

    expect(interrupt).not.toHaveBeenCalled();
    expect(settlement.list()).toEqual([]);
  });

  it('stops the run through aiAgent.interruptTask in the run’s own workspace', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ result: { data: { json: { success: true } } } }),
      ok: true,
    });
    vi.stubGlobal('fetch', fetchMock);
    const settlement = new GatewayRunSettlement({
      getServerAuth: async () => auth,
      getStorageDir: () => storageDir,
      isAlive: () => false,
      platformTasks: new Map(),
    });
    settlement.spawned({ ...run, workspaceId: 'ws-1' });

    expect(await settlement.sweep()).toBe(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://s.test/trpc/lambda/aiAgent.interruptTask');
    expect(JSON.parse(init.body)).toEqual({ json: { operationId: 'op-1', topicId: 'tpc-1' } });
    expect(init.headers).toMatchObject({ 'Oidc-Auth': 't', 'X-Workspace-Id': 'ws-1' });
  });

  it('has no ledger, and fails nothing, without a storage path', async () => {
    const { interrupt, settlement } = create({
      getStorageDir: () => {
        throw new Error('Storage path not found in store');
      },
    });

    settlement.spawned(run);
    settlement.exited('op-1', 4242, 143, null);

    expect(await settlement.sweep()).toBe(0);
    expect(interrupt).not.toHaveBeenCalled();
  });
});
