import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { goOperation } from '@/database/utils/operationSource';
import { registerTurnDeletion } from '@/database/utils/turnDeletion';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { HostStore, HostStores } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import {
  scheduleOpportunisticInterventionExpirySweep,
  scheduleOpportunisticStaleSweep,
  scheduleOpportunisticVerifySweep,
} from '../../agentRuntime/opportunisticSweep';
import { signalRunMeter } from '../../agentRuntime/runMeterReport';
import { renewAgentRunSlot } from '../../agentRuntime/runSlots';
import { scheduleInboundWebhookSweep } from '../../inboundWebhook/sweep';
import { startQueuePoll } from '../cleanupSchedule';
import { restart, restartAfterMs } from '../start/launch';
import { drainDeleted, noteDeleted } from './deletion';
import { type TurnServices, turnServices } from './services';
import { reportUnstarted } from './unstarted';
import { tellEnd, type UntoldEnd, untoldEnds } from './untoldEnds';

export const scanEveryMs = 60_000;
const scanMarginMs = 5000;
/** As far back as the reaper of the previous engine looks, for the same index. */
const oldestMs = 7 * 24 * 60 * 60_000;
/** The process that ended a turn reports it at once. */
const reportAfterMs = 60_000;
const pageSize = 500;
const repairLimit = 50;

interface ScanOptions {
  db: LobeChatDatabase;
  deploymentId: string;
  report: TurnServices['report'];
  restart: (turnId: string) => Promise<void>;
  stores: Pick<HostStores, 'all'>;
  tellEnd: (end: UntoldEnd) => Promise<void>;
}

const isOfDeployment = (deploymentId: string) =>
  and(goOperation(), sql`${op.metadata} #>> '{turn,deploymentId}' = ${deploymentId}`);
const before = (ms: number) => new Date(Date.now() - ms);

/** The running turns the engine has, a page at a time. */
export const workingTurns = (db: LobeChatDatabase, deploymentId: string, after?: string) =>
  db
    .select({
      // The driver would cut it to milliseconds.
      cursor: sql<string>`${op.createdAt}::text || '|' || ${op.id}`,
      id: op.id,
      parentId: op.parentOperationId,
      userId: op.userId,
      workspaceId: op.workspaceId,
    })
    .from(op)
    .where(
      and(
        eq(op.status, 'running'),
        gte(op.createdAt, before(oldestMs)),
        isOfDeployment(deploymentId),
        sql`coalesce(${op.metadata} #>> '{turn,epoch}', '') <> ''`,
        after === undefined
          ? undefined
          : sql`(${op.createdAt}, ${op.id}) > (${after.split('|')[0]}::timestamptz, ${after.split('|')[1]})`,
      ),
    )
    .orderBy(asc(op.createdAt), asc(op.id))
    .limit(pageSize);

/** Accepted turns the engine may never have heard of. */
export const waitingTurns = (db: LobeChatDatabase, deploymentId: string) =>
  db
    .select({ id: op.id })
    .from(op)
    .where(
      and(
        eq(op.status, 'running'),
        gte(op.createdAt, before(oldestMs)),
        lt(op.createdAt, before(restartAfterMs)),
        isOfDeployment(deploymentId),
        sql`coalesce(${op.metadata} #>> '{turn,epoch}', '') = ''`,
        sql`coalesce(${op.metadata} #>> '{turn,ask}', '') <> ''`,
      ),
    )
    .orderBy(asc(op.createdAt))
    .limit(repairLimit);

/** Turns that ended without the engine, whose end may be known to nobody. */
export const unreportedTurns = (db: LobeChatDatabase, deploymentId: string) =>
  db
    .select({ id: op.id })
    .from(op)
    .where(
      and(
        sql`${op.metadata} @> ${JSON.stringify({ turn: { deploymentId, unreported: true } })}::jsonb`,
        inArray(op.status, ['error', 'interrupted']),
        gte(op.completedAt, before(oldestMs)),
        lt(op.completedAt, before(reportAfterMs)),
      ),
    )
    .orderBy(desc(op.completedAt))
    .limit(repairLimit);

async function inParallel<T>(items: T[], width: number, work: (item: T) => Promise<unknown>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

/** A turn that fails is tried again by the next scan, and holds up no other. */
const repair = <T extends { id: string }>(
  turns: T[],
  what: string,
  work: (turn: T) => Promise<unknown>,
) =>
  inParallel(turns, 4, (turn) =>
    work(turn).catch((error) =>
      turnLog.error(`Could not ${what} a turn`, { error, operationId: turn.id }),
    ),
  );

/**
 * Says that every running turn is at work, as a step of the previous engine does
 * once a minute. A child renews the place of its parent, which holds the one
 * place of both, and a place that lapsed is not taken again.
 */
async function keepAlive(db: LobeChatDatabase, deploymentId: string) {
  let after: string | undefined;
  do {
    const page: Awaited<ReturnType<typeof workingTurns>> = await workingTurns(
      db,
      deploymentId,
      after,
    );
    await inParallel(page, 16, ({ id, parentId, userId, workspaceId }) =>
      Promise.allSettled([
        renewAgentRunSlot({ userId, workspaceId }, parentId ?? id),
        // Without a state, because the turn may have begun to wait since the page was read.
        signalRunMeter({ operationId: id, userId }),
      ]),
    );
    after = page.length === pageSize ? page.at(-1)!.cursor : undefined;
  } while (after);
}

/**
 * One server does the scan of this minute. During a deployment, others may ask only the first of the
 * stores, or only the last, so this one asks for both. The second claim ends earlier: one that
 * outlasts the first would leave the next minute to nobody. The first is enough without an answer.
 */
async function takeScan([first, ...others]: HostStore[]) {
  const own = randomUUID();
  if (!(await first.setNew('turn:scan', own, scanEveryMs))) return false;
  const taken = await Promise.all(
    others.map(async (store) => {
      try {
        if (await store.setNew('turn:scan', own, scanEveryMs - scanMarginMs)) return true;
        // Both addresses can be the same Redis, which has the first claim then.
        return (await store.get('turn:scan')) === own;
      } catch {
        return true;
      }
    }),
  );
  return taken.every(Boolean);
}

/**
 * Keeps running turns alive and picks up those a lost process left behind. Each
 * server calls it once a minute, and one of them does the work. Doing it twice
 * changes nothing.
 */
export async function scanTurns({
  db,
  deploymentId,
  report,
  restart,
  stores,
  tellEnd,
}: ScanOptions) {
  if (!(await takeScan(stores.all))) return;
  const results = await Promise.allSettled([
    keepAlive(db, deploymentId),
    waitingTurns(db, deploymentId).then((turns) =>
      repair(turns, 'restart', ({ id }) => restart(id)),
    ),
    unreportedTurns(db, deploymentId).then((turns) =>
      repair(turns, 'report', ({ id }) => reportUnstarted(db, id, report)),
    ),
    untoldEnds(db, deploymentId).then((ends) => repair(ends, 'tell the end of', tellEnd)),
  ]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

let started = false;
/** Resolves once the first scan has begun. */
export async function startTurnScan(env: Record<string, string | undefined>) {
  const deployment = readGoAgentRuntimeDeployment(env);
  if (!deployment || started) return;
  started = true;
  const db = await getServerDB();
  const services = turnServices(db, deployment);
  const { report, stores } = services;
  const deploymentId = deployment.AGENT_RUNTIME_DEPLOYMENT_ID;
  const purgeDeleted = () => drainDeleted(services);
  const purgeFailed = (error: unknown) =>
    turnLog.error('Deleted turns could not be purged', { error });
  registerTurnDeletion(async (tx, scope) => {
    // Starts now, and waits for this transaction to end.
    if (await noteDeleted(tx, scope, { deploymentId, store: stores.shared }))
      void purgeDeleted().catch(purgeFailed);
  });
  startQueuePoll(purgeDeleted, purgeFailed);
  startQueuePoll(
    async () => {
      // Otherwise only a step of the previous engine calls these. Each runs at
      // most once per interval, whoever calls it.
      scheduleOpportunisticStaleSweep();
      scheduleOpportunisticVerifySweep();
      scheduleOpportunisticInterventionExpirySweep();
      scheduleInboundWebhookSweep();
      await scanTurns({
        db,
        deploymentId,
        report,
        restart: (turnId) => restart(db, turnId, deployment),
        stores,
        tellEnd: (end) => tellEnd(db, end),
      });
    },
    (error) => turnLog.error('The scan of running turns failed', { error }),
    scanEveryMs,
  );
}
