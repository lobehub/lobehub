// Deterministic worker stub for host-only tests. The Redis scripts are exercised
// against a separate redis-server in lobehub-go and by the local live harness.
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { beforeEach, vi } from 'vitest';

import type { Command } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  type InspectResponse,
  InspectResponseSchema,
  type ScheduleRequest,
} from '@/server/modules/AgentLoop/proto/dispatch_pb';
import type { ExecutionRecord } from '@/server/modules/AgentLoop/proto/recovery_pb';

import type * as RuntimeModule from './runtimeClient';

type Client = ReturnType<typeof RuntimeModule.runtimeClient>;
const mock = vi.hoisted(() => ({
  attachSignals: vi.fn(
    async (_input: {
      operationId?: string;
      eventId?: string;
      epoch?: bigint;
      resultJson?: Uint8Array;
    }) => ({}),
  ),
  retireTrace: vi.fn(async (_input: { operationId?: string }) => ({})),
  starts: new Map<string, bigint[]>(),
  heads: new Map<string, InspectResponse>(),
  values: new Map<string, Map<string, ExecutionRecord>>(),
  scheduled: new Map<string, ScheduleRequest>(),
  commands: new Map<string, Map<string, { command: Command; digest: string }>>(),
  seq: 0n,
}));
beforeEach(() => {
  for (const map of [mock.starts, mock.heads, mock.values, mock.scheduled, mock.commands])
    map.clear();
  mock.seq = 0n;
  mock.attachSignals.mockReset();
  mock.retireTrace.mockReset();
});
const conflict = () => {
  throw new ConnectError('VERSION_CHANGED', Code.Aborted);
};
const inspect = (turnId: string) =>
  mock.heads.get(turnId) ?? create(InspectResponseSchema, { acceptedSeq: 1n, generation: 1n });
const actions = (turnId: string) => {
  if (!mock.commands.has(turnId)) mock.commands.set(turnId, new Map());
  return mock.commands.get(turnId)!;
};
const values = (turnId: string) => {
  if (!mock.values.has(turnId)) mock.values.set(turnId, new Map());
  return mock.values.get(turnId)!;
};
const key = (s: { queue?: string; turnId?: string; id?: string }) =>
  JSON.stringify([s.queue, s.turnId, s.id]);
export function testClaim(
  turnId: string,
  generation = 1n,
  claimId = 'claim-' + generation,
  workerId = 'worker',
  epoch = generation,
) {
  const head = inspect(turnId);
  Object.assign(head, {
    epoch,
    generation,
    claimId,
    workerId,
    phase: 'running',
    found: true,
    leaseUntilMs: BigInt(Date.now() + 120000),
  });
  mock.heads.set(turnId, head);
  return head;
}

const client = {
  execution: {
    read: async ({ turnId, collection, ids, cursor, limit }) => {
      const all = [...values(turnId!).values()]
        .filter(
          (item) =>
            item.collection === collection &&
            (!ids?.length || ids.includes(item.id)) &&
            (!cursor || item.id > cursor),
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const items = all.slice(0, limit || 128);
      return { items, cursor: all.length > items.length ? items.at(-1)!.id : '' };
    },
    mutate: async ({ turnId, epoch, records }) => {
      const map = values(turnId!);
      if ((epoch ?? 0n) !== inspect(turnId!).epoch)
        throw new ConnectError('STALE_EPOCH', Code.FailedPrecondition);
      // The service refuses a worker whose lease ran out, whoever comes next.
      const { leaseUntilMs, phase } = inspect(turnId!);
      if (epoch && phase === 'running' && leaseUntilMs && Number(leaseUntilMs) <= Date.now())
        throw new ConnectError('LEASE_EXPIRED', Code.FailedPrecondition);
      const ids = new Set();
      for (const item of records!) {
        const id = item.collection + ':' + item.id;
        if (ids.has(id) || (map.get(id)?.version ?? 0n) !== (item.version ?? 0n)) conflict();
        ids.add(id);
      }
      const items = records!.map((item) => {
        const id = item.collection + ':' + item.id;
        const entry = {
          ...item,
          version: ++mock.seq,
          writtenAtMs: BigInt(Date.now()),
        } as ExecutionRecord;
        if (item.remove) map.delete(id);
        else map.set(id, entry);
        return entry;
      });
      return { items, cursor: '' };
    },
    retire: async ({ turnId, deleted, abandoned }) => {
      const phase = mock.heads.get(turnId!)?.phase;
      if (abandoned && phase && phase !== 'rejected')
        throw new ConnectError('turn still active', Code.FailedPrecondition);
      mock.values.delete(turnId!);
      mock.heads.delete(turnId!);
      mock.commands.delete(turnId!);
      if (deleted || abandoned)
        for (const [id, q] of mock.scheduled) if (q.turnId === turnId) mock.scheduled.delete(id);
      return { items: [] };
    },
  },
  dispatch: {
    wake: async ({ turnId }) => ({ acceptedSeq: inspect(turnId!).acceptedSeq }),
    start: async ({ wake, plan, digest }) => {
      const id = wake!.turnId!;
      mock.starts.set(id, [...(mock.starts.get(id) ?? []), wake!.routeVersion ?? 0n]);
      const head = inspect(id);
      if (!head.found) {
        Object.assign(head, {
          found: true,
          phase: 'queued',
          generation: wake!.generation,
          plan,
          digest,
        });
        mock.heads.set(wake!.turnId!, head);
      }
      return { acceptedSeq: head.acceptedSeq };
    },
    inspect: async ({ turnId, afterSeq, commandId, limit }) => {
      const head = inspect(turnId!);
      const commands = [...actions(turnId!).values()]
        .map((e) => e.command)
        .filter((c) => (commandId ? c.commandId === commandId : c.seq > (afterSeq ?? 0n)))
        .slice(0, commandId ? 1 : (limit ?? 0));
      return { ...head, commands, duplicate: !!commandId && commands.length > 0 };
    },
    append: async ({ turnId, command, digest }) => {
      const head = inspect(turnId!);
      // The service cannot queue a command for a turn it never started.
      if (!head.found) throw new ConnectError('turn is absent', Code.NotFound);
      const prior = actions(turnId!).get(command!.commandId!);
      if (prior && prior.digest !== (digest ?? ''))
        throw new ConnectError('KEY_REUSED', Code.AlreadyExists);
      const sealed = ['committing', 'notifying', 'done'].includes(head.phase);
      if (!prior && !sealed) {
        const cmd = {
          ...command,
          seq: ++head.acceptedSeq,
          acceptedAtMs: BigInt(Date.now()),
        } as Command;
        if (cmd.kind === 'stop') head.stopRequested = true;
        if (cmd.kind === 'switch') head.latestSwitch = cmd;
        actions(turnId!).set(cmd.commandId, { command: cmd, digest: digest ?? '' });
      }
      return {
        phase: head.phase,
        duplicate: !!prior,
        sealed: sealed && !prior,
        acceptedSeq: prior?.command.seq ?? head.acceptedSeq,
      };
    },
    schedule: async (q) => {
      const prior = mock.scheduled.get(key(q));
      if (q.lease && q.lease !== prior?.lease) conflict();
      if (!q.lease && prior) {
        // The service digests the commit gate together with the payload.
        if (
          !Buffer.from(q.payload!).equals(Buffer.from(prior.payload)) ||
          !!q.afterCommit !== prior.afterCommit
        )
          throw new ConnectError('conflict', Code.AlreadyExists);
        return { accepted: false };
      }
      mock.scheduled.set(key(q), {
        ...q,
        afterCommit: !!q.afterCommit,
        lease: '',
      } as ScheduleRequest);
      return { accepted: true };
    },
    due: async (q) => {
      const items = [...mock.scheduled.values()]
        .filter(
          (e) =>
            e.queue === q.queue &&
            // A sealed event waits for the worker's own confirmed Commit.
            (q.inspectOnly || !e.afterCommit || inspect(e.turnId).phase !== 'rejected') &&
            (!q.id || key(q) === key(e)) &&
            (q.inspectOnly || e.dueAtMs <= BigInt(Date.now())),
        )
        .slice(0, q.limit || 32)
        .map((e) => {
          if (q.inspectOnly) return { ...e, lease: '' };
          const lease = String(++mock.seq);
          mock.scheduled.set(key(e), {
            ...e,
            lease,
            dueAtMs: BigInt(Date.now() + (q.leaseMs || 30000)),
          });
          return { ...e, lease };
        });
      return { items };
    },
    cancel: async (q) => ({
      accepted:
        mock.scheduled.get(key(q))?.lease === (q.lease ?? '') && mock.scheduled.delete(key(q)),
    }),
  },
  trace: {
    lookup: async () => ({ items: [], cursor: '' }),
    attachSignals: mock.attachSignals,
    retire: mock.retireTrace,
  },
} satisfies Stub<Client>;

type Stub<T> = {
  [K in keyof T]?: T[K] extends (...args: infer P) => unknown
    ? (...args: P) => Promise<unknown>
    : Stub<T[K]>;
};
vi.mock('./runtimeClient', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeModule>()),
  runtimeClient: () => client,
}));
export const runtimeFixture = mock;
