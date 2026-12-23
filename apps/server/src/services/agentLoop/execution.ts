import type { MessageInitShape } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import type {
  ExecutionRecord,
  ExecutionRecordSchema,
} from '@/server/modules/AgentLoop/proto/recovery_pb';

import { type CallBudget, runtimeClient } from './runtimeClient';

type Connection = ReturnType<typeof runtimeClient>;
type Scope = {
  client: Connection;
  deployment: LoopDeployment;
  epochs: Map<string, bigint>;
  journals: Map<string, Journal>;
};

// Explicit deployment binding, including transactions on a one-connection
// pool. The map holds no live data, leases or reusable authorization grants.
// Only a locked transaction can bind an epoch obtained from its authenticated
// request. A resumed worker cannot silently pick up a successor's epoch.
const scopes = new WeakMap<LobeChatDatabase, Scope>();
export function bindRuntime(db: LobeChatDatabase, deployment: LoopDeployment) {
  const current = scopes.get(db);
  if (current && current.deployment === deployment) return current.client;
  const client = runtimeClient(deployment, transactions.get(db)?.budget);
  scopes.set(db, { client, deployment, epochs: new Map(), journals: new Map() });
  return client;
}

export function connection(db: LobeChatDatabase, deploymentId?: string) {
  const scope = scopes.get(db);
  const deployment = scope?.deployment ?? requireLoopDeployment();
  if (deploymentId && deploymentId !== deployment.LOOP_DEPLOYMENT_ID)
    throw new ConnectError('Wrong execution deployment', Code.PermissionDenied);
  return scope?.client ?? bindRuntime(db, deployment);
}

export const executionDeployment = (db: LobeChatDatabase) =>
  scopes.get(db)?.deployment ?? requireLoopDeployment();

export function bindEpoch(
  db: LobeChatDatabase,
  turnId: string,
  epoch: bigint | number,
  /** Set inside a PostgreSQL transaction. Its writes are undone if it aborts. */
  transaction?: { xid?: string },
) {
  connection(db);
  const { epochs, journals } = scopes.get(db)!;
  epochs.set(turnId, BigInt(epoch));
  if (transaction && !journals.has(turnId))
    journals.set(turnId, { seen: new Map(), undo: new Map(), xid: transaction.xid });
}

// The execution service has to answer while row locks are held, because only it
// knows the current epoch. Bound the total time, not each call.
const lockedCallsMs = 3000;

type AfterCommit = (db: LobeChatDatabase) => Promise<unknown>;
const transactions = new WeakMap<
  LobeChatDatabase,
  { afterCommit: AfterCommit[]; budget: CallBudget }
>();

/** A PostgreSQL transaction whose execution records share its outcome. */
export async function transact<T>(
  db: LobeChatDatabase,
  work: (tx: LobeChatDatabase) => Promise<T>,
): Promise<T> {
  const afterCommit: AfterCommit[] = [];
  let inner: LobeChatDatabase | undefined;
  const result = await db.transaction(async (tx) => {
    inner = tx as unknown as LobeChatDatabase;
    transactions.set(inner, { afterCommit, budget: { leftMs: lockedCallsMs } });
    return work(inner);
  });
  for (const [turnId, { xid }] of scopes.get(inner!)?.journals ?? []) if (xid) confirm(turnId, xid);
  for (const run of afterCommit)
    await run(db).catch((error) => console.warn('[AgentLoop] Cleanup after commit failed', error));
  return result;
}

/** Remove what the committed records no longer refer to. Outside `transact`
 * the outcome is unknown, so it stays until the turn is retired. */
export const afterCommit = (db: LobeChatDatabase, run: AfterCommit) =>
  void transactions.get(db)?.afterCommit.push(run);

type Collection =
  | 'head'
  | 'launch'
  | 'plan'
  | 'model'
  | 'tool'
  | 'link'
  | 'wait'
  | 'proxy'
  | 'delegate'
  | 'grant'
  | 'approval'
  | 'session'
  | 'receipt'
  | 'snapshot'
  | 'evidence'
  | 'checkpoint'
  | 'signal'
  | 'command'
  | 'context'
  | 'interaction'
  | 'code'
  | 'attempt'
  | 'handoff'
  | 'registration'
  | 'notification'
  | 'attachment'
  | 'transfer'
  | 'external'
  | 'dispatch'
  | 'cleanup'
  | 'recovery';

export type RecordValue<T> = { data: T; id: string; version: bigint; writtenAt: Date };
export type Mutation = {
  collection: Collection;
  id: string;
  data?: unknown;
  version?: bigint;
  remove?: boolean;
  /** Nothing refers to this record yet, so it needs no way back. */
  unreferenced?: boolean;
};

function decode<T>(record: ExecutionRecord): RecordValue<T> {
  return {
    data: JSON.parse(Buffer.from(record.data).toString()) as T,
    id: record.id,
    version: record.version,
    writtenAt: new Date(Number(record.writtenAtMs)),
  };
}

/**
 * Redis cannot take part in a PostgreSQL transaction, and the epoch has to be
 * checked before COMMIT. So each write also stores what it replaced, under the
 * ID of the transaction. PostgreSQL alone decides the outcome: the next reader
 * asks it, and takes the writes of an aborted transaction back.
 */
type Journal = {
  /** The latest raw value of each record this transaction read or wrote. */
  seen: Map<string, { raw: string | null; version: bigint }>;
  undo: Map<string, Omit<Undo, 'written'> & { written?: string }>;
  version?: bigint;
  xid?: string;
};
type Undo = {
  collection: Collection;
  id: string;
  /** The replaced data, unless there was none. */
  raw: string | null;
  /** This transaction deleted the record, so nothing carries its version. */
  removed?: boolean;
  /** The version this transaction gave the record. A number counts from the
   * version of the journal: a turn numbers the records of one write in order. */
  written: number | string;
};
type StoredJournal = { undo: Undo[]; xid: string };
const journalId = 'journal';
const recordKey = (collection: string, id: string) => collection + '\0' + id;
const maxPageRecords = 64;

// Skips a query for the transactions this process has seen commit.
const committed = new Map<string, string>();
function confirm(turnId: string, xid: string) {
  committed.delete(turnId);
  committed.set(turnId, xid);
  if (committed.size > 10_000) committed.delete(committed.keys().next().value!);
}

async function outcome(db: LobeChatDatabase, turnId: string, xid: string) {
  if (committed.get(turnId) === xid) return 'committed';
  const { rows } = await db.execute<{ status: string | null }>(
    sql`select pg_xact_status(${xid}::text::xid8) as status`,
  );
  // PostgreSQL forgets only transactions far older than any open turn.
  const status = rows[0]?.status ?? 'committed';
  if (status === 'committed') confirm(turnId, xid);
  return status;
}

/** Put the records of an aborted transaction back. A record with any other
 * version was never reached, or has a newer owner. */
async function takeBack(
  db: LobeChatDatabase,
  turnId: string,
  { data, version }: RecordValue<StoredJournal>,
) {
  const { client, epochs } = scopes.get(db)!;
  const groups = new Map<Collection, Undo[]>();
  for (const entry of data.undo)
    groups.set(entry.collection, [...(groups.get(entry.collection) ?? []), entry]);
  const changes: MessageInitShape<typeof ExecutionRecordSchema>[] = [];
  for (const [collection, entries] of groups) {
    const current = new Map<string, bigint>();
    for (let i = 0; i < entries.length; i += maxPageRecords) {
      const ids = entries.slice(i, i + maxPageRecords).map(({ id }) => id);
      const { items } = await client.execution.read({ turnId, collection, ids });
      for (const item of items) current.set(item.id, item.version);
    }
    for (const { id, raw, removed, written } of entries) {
      const ours = typeof written === 'number' ? version + BigInt(written) : BigInt(written);
      const expected = removed ? 0n : ours;
      if ((current.get(id) ?? 0n) !== expected || (removed && raw === null)) continue;
      changes.push({
        collection,
        id,
        version: expected,
        ...(raw === null ? { remove: true } : { data: Buffer.from(raw) }),
      });
    }
  }
  // The journal goes last, so an interrupted repair starts again.
  changes.push({ collection: 'head', id: journalId, remove: true, version });
  const epoch = epochs.get(turnId);
  for (let i = 0; i < changes.length; i += maxPageRecords)
    await client.execution.mutate({
      turnId,
      epoch,
      records: changes.slice(i, i + maxPageRecords),
    });
}

/** The state of a turn as of the last committed transaction. With the row lock
 * held, the records of an aborted one are repaired first. */
export async function readHead<T>(
  db: LobeChatDatabase,
  turnId: string,
  locked: boolean,
  /** The epoch has to be known before a repair. */
  bound?: Promise<void>,
): Promise<RecordValue<T> | undefined> {
  const { execution } = connection(db);
  const ids = ['state', journalId];
  const load = async () => {
    const { items } = await execution.read({ turnId, collection: 'head', ids });
    const [state, journal] = ids.map((id) => items.find((item) => item.id === id));
    return { journal, state };
  };
  // Together: when the worker dies both fail, and an error nobody waits for yet
  // ends the whole process.
  let [{ journal, state }] = await Promise.all([load(), bound]);
  if (journal) {
    const stored = decode<StoredJournal>(journal);
    const status = await outcome(db, turnId, stored.data.xid);
    if (status !== 'committed' && !locked) {
      const undo = stored.data.undo.find((e) => e.collection === 'head' && e.id === 'state');
      if (!undo || !state) return state && decode<T>(state);
      return undo.raw === null ? undefined : { ...decode<T>(state), data: JSON.parse(undo.raw) };
    }
    if (status === 'aborted') {
      await takeBack(db, turnId, stored);
      ({ journal, state } = await load());
    } else if (status !== 'committed')
      // Its holder still has the row lock, or this reader has not got one.
      throw new ConnectError('Transaction outcome is unknown', Code.Unavailable);
  }
  const open = scopes.get(db)!.journals.get(turnId);
  if (locked && open) {
    open.version = journal?.version ?? 0n;
    if (state) remember(open, state);
  }
  return state && decode<T>(state);
}

function remember({ seen }: Journal, { collection, data, id, version }: ExecutionRecord) {
  seen.set(recordKey(collection, id), { raw: Buffer.from(data).toString(), version });
}

export const boundEpoch = (db: LobeChatDatabase, turnId: string) =>
  scopes.get(db)?.epochs.get(turnId);

export function onlyBoundTurn(db: LobeChatDatabase) {
  const ids = scopes.get(db)?.epochs;
  if (ids?.size !== 1) throw new Error('Expected a single locked execution');
  return ids.keys().next().value!;
}

export function records(db: LobeChatDatabase, turnId: string, explicitEpoch?: bigint) {
  const { execution } = connection(db);
  const journal = explicitEpoch === undefined ? scopes.get(db)?.journals.get(turnId) : undefined;
  async function read(request: { collection: Collection; ids?: string[]; cursor?: string }) {
    const page = await execution.read({ turnId, ...request, ...(!request.ids && { limit: 64 }) });
    if (journal) for (const item of page.items) remember(journal, item);
    return page;
  }
  async function get<T>(collection: Collection, id: string) {
    const { items } = await read({ collection, ids: [id] });
    return items.length ? decode<T>(items[0]) : undefined;
  }
  async function list<T>(collection: Collection, ids?: string[]) {
    const result: RecordValue<T>[] = [];
    if (ids) {
      for (let i = 0; i < ids.length; i += 64) {
        const page = await read({ collection, ids: ids.slice(i, i + 64) });
        result.push(...page.items.map(decode<T>));
      }
    } else {
      let cursor = '';
      do {
        const page = await read({ collection, cursor });
        result.push(...page.items.map(decode<T>));
        cursor = page.cursor;
      } while (cursor);
    }
    return result;
  }
  /** What to restore for a record this transaction changes the first time. */
  async function note(open: Journal, { collection, id, version = 0n }: Mutation) {
    const key = recordKey(collection, id);
    if (open.undo.has(key)) return;
    if (version && open.seen.get(key)?.version !== version) await get(collection, id);
    const raw = version ? (open.seen.get(key)?.raw ?? null) : null;
    open.undo.set(key, { collection, id, raw });
  }
  async function journaled(open: Journal, changes: Mutation[]) {
    if (!open.xid) {
      const { rows } = await db.execute<{ xid: string }>(
        sql`select pg_current_xact_id()::text as xid`,
      );
      open.xid = rows[0].xid;
    }
    // A turn that is being created has not been read under a lock.
    if (open.version === undefined) await readHead(db, turnId, true);
    const position = new Map(changes.map((c, i) => [recordKey(c.collection, c.id), i + 1]));
    const undo = [...open.undo].flatMap(([key, entry]) => {
      const index = position.get(key);
      const written = index ?? entry.written;
      const removed = index === undefined ? entry.removed : changes[index - 1].remove;
      // An earlier write that was refused changed nothing.
      return written === undefined ? [] : [{ ...entry, removed, written }];
    });
    const data: StoredJournal = { undo, xid: open.xid };
    return { collection: 'head' as const, id: journalId, data, version: open.version };
  }
  async function mutate(changes: Mutation[]) {
    if (!changes.length) return [];
    const epoch = explicitEpoch ?? scopes.get(db)?.epochs.get(turnId);
    if (epoch === undefined)
      throw new ConnectError('Execution mutation outside turn scope', Code.FailedPrecondition);
    const reversible = journal ? changes.filter((change) => !change.unreferenced) : [];
    for (const change of reversible) await note(journal!, change);
    // First, so that no page can be applied without the way back.
    const all: Mutation[] = reversible.length
      ? [await journaled(journal!, changes), ...changes]
      : changes;
    const encoded = all.map(({ data, unreferenced: _unreferenced, ...record }) => ({
      ...record,
      data: record.remove ? undefined : Buffer.from(JSON.stringify(data)),
    }));
    const written: ExecutionRecord[] = [];
    for (let i = 0; i < encoded.length; i += maxPageRecords) {
      const page = encoded.slice(i, i + maxPageRecords);
      const { items } = await execution.mutate({ turnId, epoch, records: page });
      written.push(...items);
    }
    if (!reversible.length) return written;
    journal!.version = written[0].version;
    for (const [i, { collection, data, id }] of encoded.entries()) {
      const key = recordKey(collection, id);
      const undo = journal!.undo.get(key);
      if (undo) {
        undo.removed = !data;
        undo.written = String(written[i].version);
      }
      journal!.seen.set(key, {
        raw: data?.toString() ?? null,
        version: data ? written[i].version : 0n,
      });
    }
    return written.slice(1);
  }
  async function write(collection: Collection, id: string, data: unknown, version = 0n) {
    return (await mutate([{ collection, id, data, version }]))[0].version;
  }
  async function replace(collection: Collection, id: string, data: unknown, unreferenced = false) {
    const old = await get(collection, id);
    return (await mutate([{ collection, id, data, unreferenced, version: old?.version }]))[0]
      .version;
  }
  async function remove(collection: Collection, id: string, version: bigint) {
    await mutate([{ collection, id, version, remove: true }]);
  }
  return { get, list, mutate, write, replace, remove };
}

export { listTurnTools } from './execution/toolRequests';
