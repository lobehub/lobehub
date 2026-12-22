import { Code, ConnectError } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import type { ExecutionRecord } from '@/server/modules/AgentLoop/proto/recovery_pb';

import { runtimeClient } from './runtimeClient';

type Connection = ReturnType<typeof runtimeClient>;
type Scope = { deployment: LoopDeployment; client: Connection; epochs: Map<string, bigint> };

// Explicit deployment binding, including transactions on a one-connection
// pool. The map holds no live data, leases or reusable authorization grants.
// Only a locked transaction can bind an epoch obtained from its authenticated
// request. A resumed worker cannot silently pick up a successor's epoch.
const scopes = new WeakMap<LobeChatDatabase, Scope>();
export function bindRuntime(db: LobeChatDatabase, deployment: LoopDeployment) {
  const current = scopes.get(db);
  if (current && current.deployment === deployment) return current.client;
  const client = runtimeClient(deployment);
  scopes.set(db, { deployment, client, epochs: new Map() });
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

export function bindEpoch(db: LobeChatDatabase, turnId: string, epoch: bigint | number) {
  connection(db);
  scopes.get(db)!.epochs.set(turnId, BigInt(epoch));
}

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
};

function decode<T>(record: ExecutionRecord): RecordValue<T> {
  return {
    data: JSON.parse(Buffer.from(record.data).toString()) as T,
    id: record.id,
    version: record.version,
    writtenAt: new Date(Number(record.writtenAtMs)),
  };
}

export function onlyBoundTurn(db: LobeChatDatabase) {
  const ids = scopes.get(db)?.epochs;
  if (ids?.size !== 1) throw new Error('Expected a single locked execution');
  return ids.keys().next().value!;
}

export function records(db: LobeChatDatabase, turnId: string, explicitEpoch?: bigint) {
  const { execution } = connection(db);
  async function get<T>(collection: Collection, id: string) {
    const { items } = await execution.read({ turnId, collection, ids: [id] });
    return items.length ? decode<T>(items[0]) : undefined;
  }
  async function list<T>(collection: Collection, ids?: string[]) {
    const result: RecordValue<T>[] = [];
    if (ids) {
      for (let i = 0; i < ids.length; i += 64) {
        const page = await execution.read({ turnId, collection, ids: ids.slice(i, i + 64) });
        result.push(...page.items.map(decode<T>));
      }
    } else {
      let cursor = '';
      do {
        const page = await execution.read({ turnId, collection, limit: 64, cursor });
        result.push(...page.items.map(decode<T>));
        cursor = page.cursor;
      } while (cursor);
    }
    return result;
  }
  async function mutate(changes: Mutation[]) {
    if (!changes.length) return [];
    const epoch = explicitEpoch ?? scopes.get(db)?.epochs.get(turnId);
    if (epoch === undefined)
      throw new ConnectError('Execution mutation outside turn scope', Code.FailedPrecondition);
    const { items } = await execution.mutate({
      turnId,
      epoch,
      records: changes.map(({ data, ...record }) => ({
        ...record,
        data: record.remove ? undefined : Buffer.from(JSON.stringify(data)),
      })),
    });
    return items;
  }
  async function write(collection: Collection, id: string, data: unknown, version = 0n) {
    return (await mutate([{ collection, id, data, version }]))[0].version;
  }
  async function replace(collection: Collection, id: string, data: unknown) {
    const old = await get(collection, id);
    return write(collection, id, data, old?.version);
  }
  async function remove(collection: Collection, id: string, version: bigint) {
    await mutate([{ collection, id, version, remove: true }]);
  }
  return { get, list, mutate, write, replace, remove };
}

export { listTurnTools } from './execution/toolRequests';
