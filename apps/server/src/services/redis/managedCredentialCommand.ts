import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';
import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const TTL_MS = 60_000;
const id = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
// Only the command and a credential REFERENCE enter Redis. Reject extra properties,
// even if a structurally compatible caller passes an object already containing env.
const commandSchema = z.strictObject({
  command: z.string().min(1),
  credentialId: z.number().int().positive(),
  cwd: z.string().optional(),
  deviceId: z.string().min(1).max(64),
  key: z.string().min(1),
  operationId: id,
  sandbox: z.boolean(),
  sandboxNetwork: z.boolean(),
  topicId: id,
  userId: id,
  workspaceId: id.optional(),
});
export type ManagedCredentialCommandInput = z.infer<typeof commandSchema>;
const recordSchema = commandSchema.extend({ expiresAt: z.number().int().positive() });

type DeviceIdentity = Pick<ManagedDevicePrincipal, 'deviceId' | 'sub' | 'workspaceId'>;

// The pool kind is significant even when a workspace and user have the same id.
// A different authenticated device must not even be able to burn this ticket.
const ticketKey = (ticket: string, { deviceId, sub, workspaceId }: DeviceIdentity) =>
  RedisKeys.agentRun.managedCredentialCommand(
    createHash('sha256')
      .update(JSON.stringify([ticket, deviceId, sub, workspaceId]))
      .digest('hex'),
  );

export const managedCredentialCommand = {
  async issue(input: ManagedCredentialCommandInput): Promise<string | null> {
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) return null;

    const redis = await getRedisServiceClient('agentRun');
    if (!redis) return null;
    const ticket = randomBytes(32).toString('base64url');
    const { deviceId, userId, workspaceId } = parsed.data;
    const key = ticketKey(ticket, { deviceId, sub: workspaceId ?? userId, workspaceId });
    const record = { ...parsed.data, expiresAt: Date.now() + TTL_MS };
    const saved = await redis.set(key, JSON.stringify(record), { nx: true, px: TTL_MS });
    return saved === 'OK' ? ticket : null;
  },

  async consume(ticket: string, principal: DeviceIdentity) {
    if (!/^[\w-]{43}$/.test(ticket)) return null;
    const redis = await getRedisServiceClient('agentRun');
    if (!redis) return null;
    // One winner across server instances. Never split this into GET and DEL.
    const raw = await redis.getdel(ticketKey(ticket, principal));
    if (!raw) return null;
    const result = recordSchema.safeParse(JSON.parse(raw));
    if (!result.success) return null;
    const grant = result.data;
    if (
      grant.expiresAt <= Date.now() ||
      grant.deviceId !== principal.deviceId ||
      grant.workspaceId !== principal.workspaceId ||
      (grant.workspaceId ?? grant.userId) !== principal.sub
    )
      return null;
    return grant;
  },
};
