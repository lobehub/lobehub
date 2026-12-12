import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';

import { getRedisServiceClient } from './client';

const TTL_MS = 60_000;

/** The pool a ticket belongs to: the device itself, in its personal or workspace scope. */
interface TicketScope {
  deviceId: string;
  userId: string;
  workspaceId?: string;
}

type DeviceIdentity = Pick<ManagedDevicePrincipal, 'deviceId' | 'sub' | 'workspaceId'>;

/**
 * One-use tickets a managed device redeems with its own identity. Only references enter Redis:
 * the schema must be strict, so an object already holding a secret is refused.
 */
export const createManagedDeviceTicket = <T extends TicketScope>(
  schema: z.ZodType<T>,
  redisKey: (digest: string) => string,
) => {
  const recordSchema = z.strictObject({
    expiresAt: z.number().int().positive(),
    grant: schema,
  });

  // The pool kind is significant even when a workspace and user have the same id.
  // A different authenticated device must not even be able to burn this ticket.
  const ticketKey = (ticket: string, { deviceId, sub, workspaceId }: DeviceIdentity) =>
    redisKey(
      createHash('sha256')
        .update(JSON.stringify([ticket, deviceId, sub, workspaceId]))
        .digest('hex'),
    );

  return {
    async issue(input: T): Promise<string | null> {
      const parsed = schema.safeParse(input);
      if (!parsed.success) return null;

      const redis = await getRedisServiceClient('agentRun');
      if (!redis) return null;
      const ticket = randomBytes(32).toString('base64url');
      const { deviceId, userId, workspaceId } = parsed.data;
      const key = ticketKey(ticket, { deviceId, sub: workspaceId ?? userId, workspaceId });
      const record = { expiresAt: Date.now() + TTL_MS, grant: parsed.data };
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
      const { expiresAt, grant } = result.data;
      if (
        expiresAt <= Date.now() ||
        grant.deviceId !== principal.deviceId ||
        grant.workspaceId !== principal.workspaceId ||
        (grant.workspaceId ?? grant.userId) !== principal.sub
      )
        return null;
      return { ...grant, expiresAt };
    },
  };
};
