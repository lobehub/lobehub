import { Code, ConnectError } from '@connectrpc/connect';
import type {
  LoopActionStatus,
  StepActivatedSkill,
  UserInterventionConfig,
  WorkRegistrationIntent,
} from '@lobechat/types';

import { closeReviews } from '@/database/models/agentTurn/approvals';
import { taskId, type TaskOwner, taskScope } from '@/database/models/agentTurn/tasks';
import type { LobeChatDatabase } from '@/database/type';

import { records, type RecordValue } from '../execution';
import { fenced } from '../state';
import { notices } from '../toolNotices';

export type Job = {
  approvalMode?: UserInterventionConfig['approvalMode'];
  approvalRequired?: boolean;
  blockedContent?: string;
  /** Why the call has no result, when nobody declined it. */
  blockedError?: Record<string, unknown>;
  /** The definition may be gone from the plan when usage is counted. */
  tool?: { apiName: string; namespace: string };
  blockedReason?: string;
  claimDigest?: string | null;
  claimedEpoch?: number | null;
  claimId?: string | null;
  deadline: Date;
  todoCallStreak?: number;
  dispatchedAt?: Date | null;
  dispatchId: string;
  executor: string;
  expiresAt?: Date | null;
  id: string;
  originTurn: string;
  ownerTurn: string;
  proposal: string;
  registrationDigest: string;
  registrationId: string;
  resourceVersion?: string | null;
  status: LoopActionStatus;
  version: number;
  waitInTurn: boolean;
};
// Private host evidence is never part of the worker's receipt or the
// assistant text. Its scope is the same accepted call and transaction.
export type BuiltinEvidence = {
  // The receipt already holds the list. A host-only marker identifies valid snapshots.
  todo?: { callId: string };
  activation?: Pick<StepActivatedSkill, 'id' | 'name'>;
  work?: {
    intent: WorkRegistrationIntent;
    identifier: string;
    apiName: string;
    callId: string;
    iterationNo: number;
  };
};
type Completion = BuiltinEvidence & {
  actionId: string;
  dispatchId: string;
  receiptId: string;
  digest: string;
  receipt: string;
  acceptedSeq: number;
};

/** Still waiting for a decision, a dispatch or a result. */
export const unresolved = (tool: Pick<Job, 'status'>) =>
  ['pending', 'approved', 'claimed'].includes(tool.status);

export const actionKey = (id: string) => taskId('tool', id);
export const dispatchKey = (id: string) => taskId('dispatch-tool', id);
type Change = Partial<
  Pick<
    Job,
    | 'ownerTurn'
    | 'proposal'
    | 'blockedContent'
    | 'status'
    | 'version'
    | 'dispatchedAt'
    | 'expiresAt'
    | 'waitInTurn'
    | 'claimDigest'
    | 'claimId'
    | 'claimedEpoch'
    | 'deadline'
    | 'resourceVersion'
  >
> & { updatedAt?: Date };

export type StoredTool = Job &
  TaskOwner &
  Partial<Completion> & {
    key: string;
    dispatchKey: string;
    createdAt: Date;
    updatedAt: Date;
  };

function hydrate(r: RecordValue<StoredTool>) {
  const tool = r.data;
  return {
    ...tool,
    deadline: new Date(tool.deadline),
    createdAt: new Date(tool.createdAt),
    updatedAt: new Date(tool.updatedAt),
    dispatchedAt: tool.dispatchedAt ? new Date(tool.dispatchedAt) : null,
    expiresAt: tool.expiresAt ? new Date(tool.expiresAt) : null,
    todoCallStreak: tool.todoCallStreak ?? null,
    claimId: tool.claimId ?? null,
    claimedEpoch: tool.claimedEpoch ?? null,
    claimDigest: tool.claimDigest ?? null,
    resourceVersion: tool.resourceVersion ?? null,
  };
}

export async function readTool(db: LobeChatDatabase, turnId: string, id: string) {
  const value = await records(db, turnId).get<StoredTool>('tool', id);
  return value ? hydrate(value) : undefined;
}

export async function listTurnTools(db: LobeChatDatabase, turnId: string) {
  return (await records(db, turnId).list<StoredTool>('tool'))
    .map(hydrate)
    .filter((t) => t.ownerTurn === turnId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

export async function registeredTools(
  db: LobeChatDatabase,
  turnId: string,
  registrationId?: string,
) {
  const store = records(db, turnId);
  if (!registrationId) return listTurnTools(db, turnId);
  const batch = await store.get<string[]>('registration', registrationId);
  if (!batch) return [];
  const values = await store.list<StoredTool>('tool', batch.data);
  if (values.length !== batch.data.length) throw new Error('Incomplete registration');
  return values.map(hydrate);
}

export async function registerTools(db: LobeChatDatabase, owner: TaskOwner, jobs: Job[]) {
  if (!jobs.length) return [];
  const { originTurn: turnId, registrationId } = jobs[0];
  if (
    jobs.some((j) => j.originTurn !== turnId || j.registrationId !== registrationId) ||
    new Set(jobs.map((j) => j.dispatchId)).size !== jobs.length ||
    new Set(jobs.map((j) => j.id)).size !== jobs.length
  )
    return [];
  const now = new Date();
  const store = records(db, turnId);
  const values = jobs.map((j) => ({
    ...taskScope(owner),
    ...j,
    approvalRequired: j.status === 'pending',
    actionId: j.id,
    key: actionKey(j.id),
    dispatchKey: dispatchKey(j.dispatchId),
    createdAt: now,
    updatedAt: now,
  }));
  try {
    await store.mutate([
      { collection: 'registration', id: registrationId, data: jobs.map((j) => j.id) },
      ...values.flatMap((data) => [
        { collection: 'tool' as const, id: data.id, data },
        { collection: 'dispatch' as const, id: data.dispatchId, data: data.id },
      ]),
    ]);
  } catch (error) {
    if (error instanceof ConnectError && error.code === Code.Aborted) return [];
    throw error;
  }
  return (
    await store.list<StoredTool>(
      'tool',
      jobs.map((j) => j.id),
    )
  ).map(hydrate);
}

export async function changeTool(
  db: LobeChatDatabase,
  id: string,
  change: Change,
  ownerTurn: string,
) {
  const store = records(db, ownerTurn);
  const current = await store.get<StoredTool>('tool', id);
  if (current?.data.ownerTurn !== ownerTurn) throw new Error('Tool ownership changed');
  const data = { ...current.data, ...change, updatedAt: change.updatedAt ?? new Date() };
  await store.write('tool', id, data, current.version);
  return hydrate({ ...current, data });
}

// A transferred approval retains its original registration. Only the
// receiving turn gets the dispatch token and can record the result.
export async function copyTransferredTool(
  db: LobeChatDatabase,
  current: ReturnType<typeof hydrate>,
) {
  const copy = await readTool(db, current.ownerTurn, current.id);
  if (copy) {
    if (
      copy.dispatchId !== current.dispatchId ||
      copy.originTurn !== current.originTurn ||
      copy.ownerTurn !== current.ownerTurn ||
      !owned(current, copy)
    )
      fenced();
    return;
  }
  await records(db, current.ownerTurn).mutate([
    { collection: 'tool', id: current.id, data: current },
    { collection: 'dispatch', id: current.dispatchId, data: current.id },
  ]);
}

/**
 * - `due`: past the current deadline, for a decision or for the result.
 * - `wait`: the turn stopped waiting. A request that can still be answered stays.
 * - `all`: no longer executable, whatever its deadline.
 */
export type ExpiryMode = 'all' | 'due' | 'wait';

/** Returns the tools closed now, and those an earlier attempt closed without
 * a result. Without ids, the whole turn has ended. */
export async function expireTools(
  db: LobeChatDatabase,
  turnId: string,
  ids?: string[],
  {
    mode = 'due',
    notice,
    outcome,
  }: {
    mode?: ExpiryMode;
    notice?: string;
    /** What a call reports instead of the usual notice. */
    outcome?: (
      tool: ReturnType<typeof hydrate>,
    ) => Promise<{ content: string; error?: Record<string, unknown> } | undefined>;
  } = {},
) {
  const store = records(db, turnId);
  const now = new Date();
  const owned = (await store.list<StoredTool>('tool', ids)).filter(
    ({ data }) => data.ownerTurn === turnId,
  );
  const due = owned.filter(
    ({ data: r }) =>
      unresolved(r) &&
      (!ids ||
        mode === 'all' ||
        (mode === 'wait' && r.status !== 'pending') ||
        new Date(r.deadline) <= now),
  );
  const closed = await Promise.all(
    due.map(async (r) => {
      const status: LoopActionStatus =
        r.data.status === 'claimed' ? 'unknown' : ids ? 'expired' : 'cancelled';
      const ended = await outcome?.(hydrate(r));
      return {
        ...r,
        data: {
          ...r.data,
          blockedContent:
            ended?.content ??
            (status === 'unknown' ? notices.unknown : (notice ?? notices[status])),
          blockedError: ended?.error,
          status,
          updatedAt: now,
          version: r.data.version + 1,
        },
      };
    }),
  );
  await store.mutate(
    closed.map(({ id, version, data }) => ({ collection: 'tool', id, version, data })),
  );
  const repeated = owned.filter(
    ({ data }) => ['cancelled', 'expired', 'unknown'].includes(data.status) && !data.receipt,
  );
  const all = [...closed, ...repeated];
  await closeReviews(
    db,
    turnId,
    all.map((r) => r.id),
    !!ids,
  );
  return all.map(hydrate);
}

function owned(owner: TaskOwner, job: TaskOwner) {
  return owner.userId === job.userId && (owner.workspaceId ?? null) === (job.workspaceId ?? null);
}

export async function readTodoReceipt(
  db: LobeChatDatabase,
  owner: TaskOwner,
  turnId: string,
  key: string,
) {
  const item = await records(db, turnId).get<string>('evidence', key);
  if (!item) return;
  const row = await readTool(db, turnId, item.data);
  if (
    row &&
    owned(owner, row) &&
    row.ownerTurn === turnId &&
    row.status === 'completed' &&
    row.executor === 'adapter' &&
    row.todo &&
    row.receipt
  )
    return { actionId: row.id, dispatchId: row.dispatchId, receipt: row.receipt };
}

export async function builtinEvidence<K extends keyof BuiltinEvidence>(
  db: LobeChatDatabase,
  owner: TaskOwner,
  turnId: string,
  kind: K,
) {
  const values = await records(db, turnId).list<{
    kind: K;
    data: NonNullable<BuiltinEvidence[K]>;
    actionId: string;
    owner: TaskOwner;
    seq: number;
  }>('evidence');
  return values
    .map((r) => r.data)
    .filter((v) => typeof v === 'object' && v.kind === kind && owned(owner, v.owner))
    .sort((a, b) => a.seq - b.seq || a.actionId.localeCompare(b.actionId))
    .map(({ actionId, data }) => ({ actionId, data }));
}

export type Executed = { calls: number; batches: number };
export async function completeTool(
  db: LobeChatDatabase,
  owner: TaskOwner & { id: string },
  data: Completion,
  change?: Change,
) {
  const store = records(db, owner.id);
  const r = await store.get<StoredTool>('tool', data.actionId);
  if (
    !r ||
    !owned(owner, r.data) ||
    r.data.ownerTurn !== owner.id ||
    r.data.dispatchId !== data.dispatchId ||
    r.data.receipt
  )
    throw new Error('Tool receipt conflict');
  const updated = { ...r.data, ...change, ...data, updatedAt: new Date() };
  const total = await store.get<Executed>('context', 'executed');
  const batchId = 'completed:' + r.data.registrationId;
  const batch = await store.get<number>('context', batchId);
  const count = (batch?.data ?? 0) + 1;
  const group = await store.get<string[]>('registration', r.data.registrationId);
  const size = group?.data.length ?? 1;
  await store.mutate([
    { collection: 'tool', id: data.actionId, data: updated, version: r.version },
    { collection: 'context', id: batchId, data: count, version: batch?.version },
    {
      collection: 'context',
      id: 'executed',
      version: total?.version,
      data: {
        calls: (total?.data.calls ?? 0) + 1,
        batches: (total?.data.batches ?? 0) + (count === size ? 1 : 0),
      },
    },
    ...(data.todo
      ? [{ collection: 'evidence' as const, id: r.data.key, data: data.actionId }]
      : []),
    ...(['work', 'activation'] as const).flatMap((kind) =>
      data[kind]
        ? [
            {
              collection: 'evidence' as const,
              id: kind + ':' + r.data.key,
              data: {
                kind,
                data: data[kind],
                actionId: r.id,
                owner: taskScope(owner),
                seq: data.acceptedSeq,
              },
            },
          ]
        : [],
    ),
  ]);
  return hydrate({ ...r, data: updated });
}
