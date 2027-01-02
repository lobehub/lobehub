import type { TurnEvent } from '@lobechat/proto/agent-runtime/host';
import { and, eq, notInArray } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { abortOperationCards } from '@/server/services/agentRuntime/abortOperationCards';
import { createHostStores } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { endedStatuses, type HostOperation } from '../host/operation';
import type { EventServices } from '../host/turnEvents';
import { acceptedTurn } from '../start/launch';
import { isTurn } from './identity';
import { turnServices } from './services';
import { endUnstarted } from './unstarted';

/**
 * A server that lost its Go engine, or cannot reach it, still has the turns that were going on.
 * They end here, in the database, once their user sends, stops or answers. A worker that is still
 * alive cannot store anything for them afterwards: it only writes to a turn that has not ended.
 * Never call this from a background job, since such a turn may belong to another server.
 */

const nothing = async () => {};

/** Does what follows the end of a run, as when Go reports it. */
const reporter = (db: LobeChatDatabase, operation: HostOperation) => async (event: TurnEvent) => {
  // Loaded late: finishing a turn reaches most of the server.
  const { TurnEvents } = await import('../host/turnEvents');
  const services = {
    attachTrace: nothing,
    cancelTools: nothing,
    db,
    followUps: { deliverBackgroundResults: nothing, startNext: nothing },
    stores: createHostStores(acceptedTurn(operation)?.deploymentId ?? 'none'),
    // The end of a turn without a parent asks the engine for nothing.
  } satisfies Partial<EventServices> as unknown as EventServices;
  await new TurnEvents(services).handle(event);
};

const read = async (db: LobeChatDatabase, turnId: string) => {
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  return operation as HostOperation | undefined;
};

async function endChildren(db: LobeChatDatabase, parent: HostOperation) {
  const children = await db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, parent.id),
        notInArray(agentOperations.status, [...endedStatuses]),
      ),
    );
  for (const { id, threadId, topicId, userId, workspaceId } of children) {
    if (isTurn(id)) {
      await endLeftTurn(db, id);
      continue;
    }
    // An external agent, which the previous engine runs.
    const { AiAgentService } = await import('@/server/services/aiAgent');
    await new AiAgentService(db, userId, { workspaceId: workspaceId ?? undefined })
      .interruptTask({
        operationId: id,
        threadId: threadId ?? undefined,
        topicId: topicId ?? undefined,
      })
      .catch((error) =>
        turnLog.error('An external agent of a left turn could not be stopped', {
          error,
          operationId: id,
        }),
      );
  }
}

/** Ends a turn as stopped, with everything it started. One that has ended keeps its result. */
export async function endLeftTurn(db: LobeChatDatabase, turnId: string) {
  const operation = await read(db, turnId);
  if (!operation) return;
  const { parentOperationId, topicId, userId } = operation;
  const isDeployed = !!readGoAgentRuntimeDeployment();
  const report = isDeployed ? turnServices(db).report : reporter(db, operation);
  // The parent ends as well, or has ended, so nobody waits for the end of a child.
  await endUnstarted(db, turnId, parentOperationId ? nothing : report, {
    // Part of it needs the engine, which cannot be reached. The scan of the turns repeats it.
    detached: isDeployed && !parentOperationId,
    left: 'stopped',
    settle: async () => {
      await endChildren(db, operation);
      if (topicId)
        await abortOperationCards(db, {
          operationId: turnId,
          topicId,
          userId,
          workspaceId: operation.workspaceId ?? undefined,
        });
    },
  });
}

/** Ends a turn that waited for an answer, which a run of the previous engine goes on with. */
export const handOverLeftTurn = (db: LobeChatDatabase, turnId: string) =>
  endUnstarted(db, turnId, nothing, { left: 'answered' });
