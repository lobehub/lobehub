import { setImmediate as nextTurn } from 'node:timers/promises';

import type { LoopAction } from '@lobechat/types';
import { expect, it, vi } from 'vitest';

import { type LockedTurn, sha256 } from '../state';
import * as privateState from '../toolSessions/privateState';
import { pendingCodeCalls } from './ledger';

const listProxies = vi.hoisted(() => vi.fn());
vi.mock('../execution/proxyRequests', () => ({ listProxies }));

it('bounds private argument reads, preserving parent bindings and rejecting stale digests', async () => {
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  const deploymentId = 'ledger-test';
  const parents: LoopAction[] = Array.from({ length: 19 }, (_, index) => ({
    actionId: 'parent-' + index,
    argsDigest: sha256('{}'),
    arguments: '{}',
    callId: 'call-' + index,
    deadlineMs: 100 + index,
    executor: 'code',
    name: 'execute',
    status: 'claimed',
    target: 'test',
    version: 1,
  }));
  const open = privateState.open;
  let active = 0,
    peak = 0;
  const read = vi.spyOn(privateState, 'open').mockImplementation(async (...parameters) => {
    peak = Math.max(peak, ++active);
    try {
      await nextTurn();
      return await open(...parameters);
    } finally {
      active--;
    }
  });
  try {
    const rows: {
      argsDigest: string;
      id: string;
      name: string;
      parent: string;
      sealedArguments: string;
      version: number;
    }[] = [];
    for (const [index, parent] of parents.entries()) {
      const id = 'proxy-' + index;
      const args = JSON.stringify({ index });
      rows.push({
        id,
        parent: parent.actionId,
        version: 1,
        name: 'write',
        argsDigest: sha256(args),
        sealedArguments: await privateState.seal(deploymentId, id, 1, { args, target: 'test' }),
      });
    }
    listProxies.mockImplementation(async () =>
      rows.map((r) => ({ ...r, parentActionId: r.parent, status: 'pending' })),
    );
    const turn = {
      row: { id: 'turn' },
      state: { deploymentId },
      db: {},
    } as unknown as LockedTurn;
    const pending = await pendingCodeCalls(turn, parents.toReversed());
    expect(pending.map((row) => [row.parentActionId, row.deadlineMs, row.arguments])).toEqual(
      parents.map((parent, index) => [
        parent.actionId,
        parent.deadlineMs,
        JSON.stringify({ index }),
      ]),
    );
    expect(peak).toBe(8);
    rows.at(-1)!.argsDigest = sha256('changed');
    await expect(pendingCodeCalls(turn, parents)).rejects.toThrow('REVOKED');
  } finally {
    read.mockRestore();
    vi.unstubAllEnvs();
  }
});
