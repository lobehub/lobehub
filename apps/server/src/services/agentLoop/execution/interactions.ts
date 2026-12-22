import type { LobeChatDatabase } from '@/database/type';

import { executionDeployment, onlyBoundTurn, records } from '../execution';
import { acknowledge, claim, schedule } from '../work';
import { actionKey } from './toolRequests';

type Interaction = {
  actionId: string;
  binding: string;
  deploymentId: string;
  kind: 'mcp' | 'code';
  version: number;
  round: number;
  phase: 'input' | 'queued' | 'poll' | 'reading' | 'executing' | 'closed';
  responseDigests: Record<string, string>;
  checkpoint?: string | null;
  nextDue?: Date | null;
  deadline: Date;
  updatedAt?: Date;
};
type Patch = Partial<Omit<Interaction, 'deploymentId' | 'actionId' | 'kind' | 'nextDue'>> & {
  nextDue?: Date | null | 'now';
};

export async function readSession(
  db: LobeChatDatabase,
  turnId: string,
  actionId: string,
  deploymentId: string,
) {
  const entry = await records(db, turnId).get<Interaction>('session', actionId);
  if (!entry || entry.data.deploymentId !== deploymentId) return;
  const item = entry.data;
  const nextDue = item.nextDue ? new Date(item.nextDue) : null;
  return {
    ...item,
    key: actionKey(actionId),
    owner: turnId,
    nextDue,
    due: !!nextDue && nextDue <= new Date(),
    checkpoint: item.checkpoint ?? null,
    deadline: new Date(item.deadline),
  };
}

async function patch(
  db: LobeChatDatabase,
  id: string,
  value: Patch,
  mode: 'create' | 'update' | 'app',
  deploymentId?: string,
) {
  const owner = onlyBoundTurn(db);
  const store = records(db, owner);
  const prior = await store.get<Interaction>('session', id);
  if (
    (mode === 'update' && !prior) ||
    (mode === 'create' && prior) ||
    (mode === 'app' &&
      prior &&
      !(
        prior.data.kind === 'mcp' &&
        prior.data.phase === 'closed' &&
        prior.data.deploymentId === deploymentId
      ))
  )
    return;
  const body = {
    ...prior?.data,
    ...value,
    actionId: id,
    updatedAt: value.updatedAt ?? new Date(),
  } as Interaction;
  // An immediate wake must not inherit the producer clock. Redis leases
  // and the resume guard both recognize the epoch as already due.
  if ('nextDue' in value) body.nextDue = value.nextDue === 'now' ? new Date(0) : value.nextDue;
  if (!body.deploymentId || !body.kind) throw new Error('Missing interaction scope');
  if (body.nextDue) {
    const nextDue = new Date(body.nextDue).getTime();
    await schedule(
      db,
      'tools',
      {
        turnId: owner,
        kind: 'session',
        actionId: id,
        generation: body.version,
        eventId: 'session:' + id + ':' + body.version + ':' + nextDue,
      },
      nextDue,
    );
  }
  await store.write('session', id, body, prior?.version);
  return {
    key: actionKey(id),
    owner,
    version: body.version,
    nextDue: body.nextDue,
    deploymentId: body.deploymentId,
  };
}

export async function putInteraction(
  db: LobeChatDatabase,
  { actionId, ...value }: Interaction,
  mode: 'create' | 'once' | 'app' = 'create',
) {
  const item = await patch(
    db,
    actionId,
    value,
    mode === 'app' ? 'app' : 'create',
    value.deploymentId,
  );
  if (!item && mode === 'create') throw new Error('Duplicate tool interaction');
  return item;
}

export function changeInteraction(db: LobeChatDatabase, id: string, update: Patch) {
  return patch(db, id, update, 'update');
}

export async function interruptInteractions(db: LobeChatDatabase, turnId: string) {
  const pending = (await records(db, turnId).list<Interaction>('session')).filter(
    (r) => r.data.phase !== 'closed',
  );
  for (const r of pending) await changeInteraction(db, r.id, { nextDue: 'now' });
  return pending.map((r) => ({ ...r.data, owner: turnId, key: actionKey(r.id) }));
}

export async function dueInteractions(db: LobeChatDatabase, deployment: string, capacity: number) {
  if (deployment !== executionDeployment(db).LOOP_DEPLOYMENT_ID) return [];
  const batch = await claim(db, 'tools', capacity);
  const tasks = [];
  for (const item of batch) {
    const task = item.actionId && (await readSession(db, item.turnId, item.actionId, deployment));
    if (!task || task.version !== item.generation || !task.nextDue || task.phase === 'closed') {
      await acknowledge(db, item);
      continue;
    }
    if (task.due) tasks.push({ ...task, event: item });
  }
  return tasks;
}
