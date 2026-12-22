import type { LoopHandoff } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { waitKey, waits } from '@/database/models/agentTurn/waits';
import { agentLoopOutbox } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { expireAction } from './actions';
import { actionOwner } from './actionState';
import { change } from './controlReceipt';
import { type LockedTurn, sha256 } from './state';
import { controlledTurn } from './transaction';

type Alarm = Extract<LoopHandoff, { kind: 'action' | 'wait' }>;
function alarm({ row, state }: LockedTurn, nextAt: Date, handoff: Alarm) {
  return {
    eventId: 'deadline:' + sha256(JSON.stringify([row.id, handoff])),
    kind: 'deadline' as const,
    deploymentId: state.deploymentId,
    turnId: row.id,
    generation: state.generation,
    acceptedSeq: state.acceptedSeq,
    nextAt,
    handoff,
  };
}
export function scheduleWait(turn: LockedTurn, parkId: string, deadline: Date) {
  return turn.db
    .insert(agentLoopOutbox)
    .values(alarm(turn, deadline, { kind: 'wait', parkId, epoch: turn.state.epoch }));
}

export async function scheduleDeadlines(
  turn: LockedTurn,
  jobs: { id: string; status: string; deadline: Date }[],
) {
  const alarms = jobs
    .filter((j) => j.status !== 'limited')
    .map((job) => alarm(turn, job.deadline, { kind: 'action', actionId: job.id }));
  if (alarms.length) await turn.db.insert(agentLoopOutbox).values(alarms);
}

// The due index is only a candidate list. After a transfer the current owner
// decides. A late deadline cannot expire a different park of the same turn.
export async function deliverDeadline(
  db: LobeChatDatabase,
  config: LoopDeployment,
  turnId: string,
  alarm: LoopHandoff | null,
) {
  if (alarm?.kind === 'wait') {
    await controlledTurn(
      db,
      config,
      turnId,
      { ...change('deadline', turnId + '/' + alarm.parkId, alarm), finish: true },
      async (turn) => {
        if (
          turn.state.phase !== 'parked' ||
          turn.state.epoch !== alarm.epoch ||
          turn.state.parkId !== alarm.parkId
        )
          return;
        const [row] = await turn.db
          .select({ ids: waits.waitFor })
          .from(waits)
          .where(and(eq(waits.id, waitKey(turnId, alarm.parkId)), eq(waits.active, true)));
        if (!row) throw new Error('Missing wait receipt');
        await expireAction(turn, row.ids, true);
      },
    );
  } else if (alarm?.kind === 'action') {
    const id = await actionOwner(db, alarm.actionId);
    await controlledTurn(
      db,
      config,
      id,
      { ...change('deadline', turnId + '/' + alarm.actionId, alarm), finish: true },
      async (turn) => {
        if ((await actionOwner(turn.db, alarm.actionId)) !== id)
          throw new Error('Action transferred');
        await expireAction(turn, [alarm.actionId]);
      },
    );
  } else throw new Error('Invalid deadline');
}
