import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { startTurn } from './delivery';
import { runtimeFixture } from './runtime.testHelper';

// Reconciliation after an acknowledged Start must not cause a second wake.
export async function captureStartDeliveries(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
) {
  await startTurn(db, deployment, turnId);
  await startTurn(db, deployment, turnId);
  return runtimeFixture.starts.get(turnId) ?? [];
}
