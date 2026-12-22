import type { Recovery } from '@/server/modules/AgentLoop/proto/control_pb';

import { type Wait, waitRecord } from './execution/waits';
import type { LockedTurn } from './state';

// Go restores its own checkpoint. The host retains only the bounded,
// audience-specific view that a browser can read after the lease is gone.
export async function saveWait(
  turn: LockedTurn,
  receipt: Omit<Wait, 'recovery'>,
  _input: Recovery,
  _delta: unknown,
) {
  await waitRecord(turn.db, receipt);
}
