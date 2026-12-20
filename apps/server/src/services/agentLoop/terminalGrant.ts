import type { LobeChatDatabase } from '@lobechat/database';
import { z } from 'zod';

import { revoked } from './state';
import { workspaceDeviceGrant } from './workspaceDevice';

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
  const current = await workspaceDeviceGrant(db, input, input.deviceId);
  if (!current || current.deviceGrantRevision !== input.deviceGrantRevision) revoked();
  return { deviceOwnerId: current.deviceOwnerId };
}
