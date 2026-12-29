import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HETERO_PREWARM_CLAIM_READY_LINE,
  HETERO_PREWARM_MAX_LIFETIME_MS,
} from '../protocol/prewarm';
import { HeteroPrewarmPool, type PrewarmSpareSpec } from './prewarmPool';

interface FakeSpare {
  child: ChildProcess;
  ended: boolean;
  killed: boolean;
  lines: () => any[];
}

const fakeSpare = (): FakeSpare => {
  const emitter = new EventEmitter() as ChildProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let written = '';
  const spare: FakeSpare = {
    child: emitter,
    ended: false,
    killed: false,
    lines: () =>
      written
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
  stdin.on('data', (chunk) => (written += chunk.toString()));
  stdin.on('finish', () => (spare.ended = true));
  Object.assign(emitter, {
    kill: () => {
      spare.killed = true;
      return true;
    },
    exitCode: null,
    pid: undefined,
    signalCode: null,
    stdin,
    stdout,
  });
  return spare;
};

const spec = (overrides: Partial<PrewarmSpareSpec> = {}): PrewarmSpareSpec => ({
  args: ['--model', 'sonnet'],
  cwd: '/work',
  permissionMode: 'bypassPermissions',
  ...overrides,
});

const run = {
  identity: { jwt: 'jwt', operationId: 'op_1', serverUrl: 'https://s', topicId: 'tpc_1' },
  input: 'hello',
};

describe('HeteroPrewarmPool', () => {
  let spares: FakeSpare[];
  let pool: HeteroPrewarmPool;

  beforeEach(() => {
    vi.useFakeTimers();
    spares = [];
    pool = new HeteroPrewarmPool({
      claimTimeoutMs: 1000,
      spawnSpare: () => {
        const spare = fakeSpare();
        spares.push(spare);
        return spare.child;
      },
      ttlMs: 60_000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts one spare per launch and keeps it alive on repeat', async () => {
    expect(pool.warm(spec(), 'tpc_1')).toBe('started');
    expect(pool.warm(spec(), 'tpc_1')).toBe('kept');
    await vi.advanceTimersByTimeAsync(0);
    expect(spares).toHaveLength(1);
    expect(spares[0].lines()).toEqual([{ type: 'init' }, { type: 'keepalive' }]);
  });

  it('hands a claim to the matching spare once it acknowledges', async () => {
    pool.warm(spec());
    const claiming = pool.claim(spec(), run);
    await vi.advanceTimersByTimeAsync(0);
    expect(spares[0].lines()).toEqual([{ type: 'init' }, { ...run, type: 'claim' }]);
    expect(spares[0].ended).toBe(true);
    spares[0].child.stdout!.emit(
      'data',
      Buffer.from(`noise\n${HETERO_PREWARM_CLAIM_READY_LINE}\n`),
    );
    expect(await claiming).toBe(spares[0].child);
    // Used once: the next claim finds nothing.
    expect(await pool.claim(spec(), run)).toBeUndefined();
  });

  it('forwards spare output without the ready line', async () => {
    const forwarded = new PassThrough();
    let output = '';
    forwarded.on('data', (chunk) => (output += chunk.toString()));
    const spare = fakeSpare();
    pool = new HeteroPrewarmPool({ spawnSpare: () => spare.child, stdout: forwarded });
    pool.warm(spec());
    const claiming = pool.claim(spec(), run);
    spare.child.stdout!.emit(
      'data',
      Buffer.from(`before\n${HETERO_PREWARM_CLAIM_READY_LINE}\nafter\n`),
    );
    expect(await claiming).toBe(spare.child);
    expect(output).toBe('before\nafter\n');
  });

  it('starts a spare with the core instruction it was warmed for, and serves only that one', async () => {
    pool.warm(spec({ systemPrompt: 'Answer like a pirate.' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(spares[0].lines()).toEqual([{ systemPrompt: 'Answer like a pirate.', type: 'init' }]);

    expect(await pool.claim(spec({ systemPrompt: 'Answer briefly.' }), run)).toBeUndefined();
    expect(await pool.claim(spec(), run)).toBeUndefined();
    expect(spares[0].ended).toBe(false);
  });

  it('never hands a spare to a dispatch launched differently', async () => {
    pool.warm(spec({ resumeSessionId: 'sess_a' }));
    expect(await pool.claim(spec({ resumeSessionId: 'sess_b' }), run)).toBeUndefined();
    expect(await pool.claim(spec(), run)).toBeUndefined();
    expect(pool.size).toBe(1);
  });

  it('kills a spare that does not acknowledge, so the run goes cold', async () => {
    pool.warm(spec());
    const claiming = pool.claim(spec(), run);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await claiming).toBeUndefined();
    expect(spares[0].killed).toBe(true);
  });

  it('gives up on a spare that exits during its claim', async () => {
    pool.warm(spec());
    const claiming = pool.claim(spec(), run);
    spares[0].child.emit('exit', 0, null);
    expect(await claiming).toBeUndefined();
  });

  it('stops offering a spare before its own wait runs out, and drops it', async () => {
    pool.warm(spec());
    await vi.advanceTimersByTimeAsync(55_000);
    expect(spares[0].ended).toBe(true);
    expect(await pool.claim(spec(), run)).toBeUndefined();
  });

  it('signals a dropped spare that has not stopped after its grace period', async () => {
    pool.warm(spec({ cwd: '/a' }), 'tpc_1');
    pool.warm(spec({ cwd: '/b' }), 'tpc_1');
    pool.dropTopic('tpc_1');
    Object.assign(spares[1].child, { exitCode: 0 });
    await vi.advanceTimersByTimeAsync(4999);
    expect(spares[0].killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(spares.map((spare) => spare.killed)).toEqual([true, false]);
  });

  it('caps keepalives at the spare lifetime', async () => {
    pool.warm(spec());
    for (let elapsed = 0; elapsed < HETERO_PREWARM_MAX_LIFETIME_MS; elapsed += 30_000) {
      await vi.advanceTimersByTimeAsync(30_000);
      pool.warm(spec());
    }
    // The original spare was dropped at its lifetime; a new one replaced it.
    expect(spares[0].ended).toBe(true);
    expect(spares.length).toBeGreaterThan(1);
  });

  it('evicts the least recently used spare past the cap', async () => {
    pool.warm(spec({ cwd: '/a' }));
    await vi.advanceTimersByTimeAsync(10);
    pool.warm(spec({ cwd: '/b' }));
    await vi.advanceTimersByTimeAsync(10);
    pool.warm(spec({ cwd: '/a' }));
    pool.warm(spec({ cwd: '/c' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(spares.map((spare) => spare.ended)).toEqual([false, true, false]);
    expect(pool.size).toBe(2);
  });

  it('retires the spares of a topic that ran', async () => {
    pool.warm(spec({ cwd: '/a' }), 'tpc_1');
    pool.warm(spec({ cwd: '/b' }), 'tpc_2');
    pool.dropTopic('tpc_1');
    await vi.advanceTimersByTimeAsync(0);
    expect(spares.map((spare) => spare.ended)).toEqual([true, false]);
  });

  it('forgets a spare that exits by itself', async () => {
    pool.warm(spec());
    spares[0].child.emit('exit', 0, null);
    expect(pool.size).toBe(0);
    expect(pool.warm(spec())).toBe('started');
  });
});
