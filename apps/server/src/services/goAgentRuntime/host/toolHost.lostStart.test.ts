// @vitest-environment node
import { Code, ConnectError } from '@connectrpc/connect';
import type { ToolRunResult } from '@lobechat/agent-runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type HostKey,
  type HostStore,
  hostStores,
  memoryStore,
} from '@/server/services/redis/agentRuntimeHost';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, collect, executeResult, request, seed, services } from './host.testHelper';
import { ToolHost } from './toolHost';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const done: ToolRunResult = { content: 'done', success: true };

/** Redis that can lose writes it has just acknowledged, as a replica that takes over may. */
function forgetfulStore() {
  const store = memoryStore();
  const written = new Set<HostKey>();
  const noted: HostStore = {
    ...store,
    set: (key, ...rest) => {
      written.add(key);
      return store.set(key, ...rest);
    },
    setNew: (key, ...rest) => {
      written.add(key);
      return store.setNew(key, ...rest);
    },
  };
  const lose = async (keys = [...written]) => {
    for (const key of keys) await store.delete(key);
    written.clear();
  };
  return { lose, store: noted, written };
}

function slowTool() {
  const gate = Promise.withResolvers<ToolRunResult>();
  const started = Promise.withResolvers<void>();
  const spy = vi
    .spyOn(ToolExecutionService.prototype, 'executeTool')
    .mockImplementation(async () => {
      started.resolve();
      return (await gate.promise) as never;
    });
  return { finish: gate.resolve, spy, started: started.promise };
}

beforeEach(() => seed(db));
afterEach(async () => {
  await drainAfterTasks();
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

describe('a store that lost the start of a call', () => {
  const never = new AbortController().signal;
  const replica = (store: HostStore) => new ToolHost(services(db, { stores: hostStores(store) }));

  /** The engine lost the connection to the replica that runs the call. */
  async function started(store: HostStore) {
    const tool = slowTool();
    const message = await request(undefined, { deadlineMs: BigInt(Date.now() + 60_000) });
    const connection = new AbortController();
    const first = collect(replica(store).execute(message, connection.signal));
    await tool.started;
    const disconnect = async () => {
      connection.abort();
      await first;
    };
    return { ...tool, disconnect, message };
  }

  it('does not start it again while it runs, once its process has spoken', async () => {
    const { lose, store, written } = forgetfulStore();
    const { disconnect, finish, message, spy } = await started(store);
    // The claim, the start and the first sign of life are written within milliseconds.
    await vi.waitFor(() => expect(written.size).toBe(3));
    await lose();
    await disconnect();
    await vi.waitFor(() => expect(written.size).toBeGreaterThan(0), 8000);
    const again = executeResult(replica(store), message);
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    finish(done);
    expect((await again).content).toBe('done');
    expect(spy).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('says the start again, so that a process that dies later leaves it behind', async () => {
    const { lose, store, written } = forgetfulStore();
    const { disconnect, finish } = await started(store);
    await vi.waitFor(() => expect(written.size).toBe(3));
    const start = [...written].find((key) => key.startsWith('tool:started:'))!;
    await lose();
    await vi.waitFor(async () => expect(await store.get(start)).not.toBeNull(), 8000);
    await disconnect();
    finish(done);
  }, 15_000);

  it('gives its reply to whoever asks after it ended', async () => {
    const { lose, store, written } = forgetfulStore();
    const { disconnect, finish, message, spy } = await started(store);
    finish(done);
    await vi.waitFor(() =>
      expect([...written].some((key) => key.startsWith('tool:reply:'))).toBe(true),
    );
    await disconnect();
    await lose([...written].filter((key) => !key.startsWith('tool:reply:')));
    expect((await executeResult(replica(store), message)).content).toBe('done');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('keeps a request that waits on another replica waiting', async () => {
    const { lose, store, written } = forgetfulStore();
    const { finish, message } = await started(store);
    const other = replica(store).execute(message, never);
    expect((await other.next()).value?.kind.case).toBe('accepted');
    const reply = other.next().catch((error) => ConnectError.from(error).code);
    await vi.waitFor(() => expect(written.size).toBe(3));
    const start = [...written].filter((key) => !key.startsWith('tool:alive:'));
    await lose(start);
    await new Promise((resolve) => {
      setTimeout(resolve, 800);
    });
    finish(done);
    const answer = await reply;
    expect(answer).not.toBe(Code.Unavailable);
    expect(answer).toMatchObject({ value: { kind: { case: 'result' } } });
  });
});
