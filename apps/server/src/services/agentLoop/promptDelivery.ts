import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { childStartPrefix, pendingEvent } from './delivery';
import { bindRuntime, connection } from './execution';
import type { LoopState } from './state';

// How long the worker needs to record that it received the confirmed Commit.
const confirmationMs = [10, 20, 40, 80, 150, 300, 600, 1200];

/** The queue releases the effects of a Commit once the worker recorded it. */
async function confirmed(db: LobeChatDatabase, turnId: string) {
  const { dispatch } = connection(db);
  for (const delay of [0, ...confirmationMs]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const { found, phase } = await dispatch.inspect({ turnId });
    if (!found || phase === 'notifying' || phase === 'done') return found;
  }
  return false;
}

/**
 * Run one queued delivery as soon as the response is out, the way the previous
 * engine started such work directly. The queue still owns it: it decides who
 * runs an event, and its poller picks up whatever is missed here.
 */
function deliverSoon(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  eventId: string,
  afterCommit: boolean,
) {
  afterUnscoped(async () => {
    try {
      bindRuntime(db, deployment);
      if (afterCommit && !(await confirmed(db, turnId))) return;
      const { deliverEvent } = await import('./outbox');
      await deliverEvent(db, deployment, turnId, eventId);
    } catch {
      console.warn('[AgentLoop] Delivery left to the queue', { turnId });
    }
  });
}

export const startChildSoon = (
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  actionId: string,
) => deliverSoon(db, deployment, turnId, childStartPrefix + actionId, false);

/** What someone is waiting for when a turn ends: its parent, or the messages
 * queued behind it. */
export function deliverOutcomeSoon(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  state: LoopState,
) {
  if (!state.branchId) return;
  const { eventId } = pendingEvent(turnId, state, state.child ? 'child-complete' : 'followUp');
  deliverSoon(db, deployment, turnId, eventId, true);
}
