import { create, toBinary } from '@bufbuild/protobuf';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { writeOutcome } from './outcome';
import { neverStarted, sha256 } from './state';
import { lockBranch, readTurn } from './transaction';

// The worker holds no record of these turns, so it can neither queue a command
// nor commit them. Finish them here, with the same effects as any other turn. A
// Start still in flight finds the committed row at Acquire.
async function close(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  commitId: string,
  outcome: { errorMessage?: string; finishReason: string },
  eligible = neverStarted,
) {
  return db.transaction(async (tx) => {
    const inner = tx as unknown as LobeChatDatabase;
    await lockBranch(inner, turnId);
    const turn = await readTurn(inner, deployment, turnId, true);
    if (!eligible(turn)) return false;
    const result = create(ModelResultSchema, outcome);
    await writeOutcome(turn, result, {
      commitDigest: sha256(toBinary(ModelResultSchema, result)),
      commitId,
    });
    return true;
  });
}

export const stopUnstarted = (db: LobeChatDatabase, deployment: LoopDeployment, turnId: string) =>
  close(db, deployment, turnId, 'stop-before-start', { finishReason: 'stopped' });

/** The callback that links a turn to its owner failed, or its process is gone. */
export const failHostStart = (db: LobeChatDatabase, deployment: LoopDeployment, turnId: string) =>
  close(
    db,
    deployment,
    turnId,
    'host-start-failed',
    { errorMessage: 'Host callback failed', finishReason: 'error' },
    (turn) => neverStarted(turn) && !!turn.state.startPending,
  );
