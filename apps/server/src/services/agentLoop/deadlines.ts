import type { LoopHandoff } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { expireAction } from './actions';
import { readTool } from './execution/toolRequests';
import { readWait } from './execution/waits';
import { change } from './mutation';
import { type LockedTurn } from './state';
import { controlledTurn } from './transaction';
import { acknowledge, alarmId, schedule } from './work';

type Alarm = Extract<LoopHandoff, { kind: 'action' | 'wait' }>;

function alarm({ row, db }: LockedTurn, nextAt: Date, handoff: Alarm) {
  return schedule(
    db,
    'delivery',
    { turnId: row.id, kind: 'deadline', handoff, eventId: alarmId(row.id, handoff) },
    nextAt.getTime(),
  );
}
export function cancelDeadline({ row, db }: LockedTurn, handoff: Alarm) {
  return acknowledge(db, {
    id: alarmId(row.id, handoff),
    turnId: row.id,
    queue: 'delivery',
    lease: '',
  });
}
export function scheduleWait(turn: LockedTurn, parkId: string, deadline: Date) {
  return alarm(turn, deadline, { kind: 'wait', parkId, epoch: turn.state.epoch });
}
export async function scheduleDeadlines(
  turn: LockedTurn,
  jobs: { id: string; status: string; deadline: Date }[],
) {
  for (const job of jobs)
    if (['pending', 'approved', 'claimed'].includes(job.status))
      await alarm(turn, job.deadline, { kind: 'action', actionId: job.id });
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
        const wait = await readWait(turn.db, turnId);
        if (!wait?.active || wait.parkId !== alarm.parkId) throw new Error('Missing wait receipt');
        await expireAction(turn, wait.waitFor, true);
      },
    );
  } else if (alarm?.kind === 'action') {
    const stored = await readTool(db, turnId, alarm.actionId);
    if (!stored || !['pending', 'approved', 'claimed'].includes(stored.status)) return;
    const id = stored.ownerTurn;
    await controlledTurn(
      db,
      config,
      id,
      { ...change('deadline', turnId + '/' + alarm.actionId, alarm), finish: true },
      async (turn) => {
        if ((await readTool(turn.db, id, alarm.actionId))?.ownerTurn !== id)
          throw new Error('Action transferred');
        await expireAction(turn, [alarm.actionId]);
      },
    );
  } else throw new Error('Invalid deadline');
}
