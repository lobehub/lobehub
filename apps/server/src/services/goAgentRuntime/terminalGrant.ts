import type { LobeChatDatabase } from '@lobechat/database';
import { z } from 'zod';

import { revoked } from './scope';
import { deviceGrantOfRevision } from './workspaceDevice';

const id = z.string().min(1).max(256);
export const terminalGrantInput = z
  .object({
    userId: id,
    workspaceId: id,
    deviceId: id,
    deviceGrantRevision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

/** Resolve only a current, known grant. Owner identity stays inside the
 * control plane, never in the user's bearer token or a browser frame. */
export async function resolveTerminalGrant(
  db: LobeChatDatabase,
  input: z.infer<typeof terminalGrantInput>,
) {
  const { deviceGrantRevision, deviceId } = input;
  const current = await deviceGrantOfRevision(db, input, deviceId, deviceGrantRevision);
  if (!current) revoked();
  return { deviceOwnerId: current.deviceOwnerId };
}
