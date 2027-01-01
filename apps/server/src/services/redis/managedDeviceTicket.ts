import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import type { ManagedDevicePrincipal } from '@/libs/trpc/utils/internalJwt';

import { getRedisServiceClient } from './client';

const DEFAULT_TTL_MS = 60_000;

export interface IdentityTicketOptions {
  /** Ticket lifetime in milliseconds. Defaults to 60s for single-use dispatch tickets. */
  ttlMs?: number;
}

/** The pool a ticket belongs to: the device itself, in its personal or workspace scope. */
interface TicketScope {
  deviceId: string;
  userId: string;
  workspaceId?: string;
}

type DeviceIdentity = Pick<ManagedDevicePrincipal, 'deviceId' | 'sub' | 'workspaceId'>;

/**
 * Identity-bound tickets, redeemable only by the identity they were issued for. Only references
 * enter Redis: the schema must be strict, so an object already holding a secret is refused.
 *
 * `consume` is atomic one-use (`GETDEL`); `read` is non-destructive (`GET`) for tickets whose
 * caller re-validates a live operation on every redemption (e.g. multi-command Hand exec env).
 */
const createIdentityTicket = <T, P>(
  schema: z.ZodType<T>,
  redisKey: (digest: string) => string,
  identity: { ofGrant: (grant: T) => unknown[]; ofPrincipal: (principal: P) => unknown[] },
  options: IdentityTicketOptions = {},
) => {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const recordSchema = z.strictObject({
    expiresAt: z.number().int().positive(),
    grant: schema,
  });

  // A different authenticated identity must not even be able to burn this ticket.
  const ticketKey = (ticket: string, who: unknown[]) =>
    redisKey(
      createHash('sha256')
        .update(JSON.stringify([ticket, ...who]))
        .digest('hex'),
    );

  const parseRaw = (raw: string | null, who: unknown[]) => {
    if (!raw) return null;
    const result = recordSchema.safeParse(JSON.parse(raw));
    if (!result.success) return null;
    const { expiresAt, grant } = result.data;
    if (expiresAt <= Date.now() || JSON.stringify(identity.ofGrant(grant)) !== JSON.stringify(who))
      return null;
    return { ...grant, expiresAt };
  };

  return {
    async issue(input: T): Promise<string | null> {
      const parsed = schema.safeParse(input);
      if (!parsed.success) return null;

      const redis = await getRedisServiceClient('agentRun');
      if (!redis) return null;
      const ticket = randomBytes(32).toString('base64url');
      const key = ticketKey(ticket, identity.ofGrant(parsed.data));
      const record = { expiresAt: Date.now() + ttlMs, grant: parsed.data };
      const saved = await redis.set(key, JSON.stringify(record), { nx: true, px: ttlMs });
      return saved === 'OK' ? ticket : null;
    },

    async consume(ticket: string, principal: P) {
      if (!/^[\w-]{43}$/.test(ticket)) return null;
      const redis = await getRedisServiceClient('agentRun');
      if (!redis) return null;
      const who = identity.ofPrincipal(principal);
      // One winner across server instances. Never split this into GET and DEL.
      return parseRaw(await redis.getdel(ticketKey(ticket, who)), who);
    },

    async read(ticket: string, principal: P) {
      if (!/^[\w-]{43}$/.test(ticket)) return null;
      const redis = await getRedisServiceClient('agentRun');
      if (!redis) return null;
      const who = identity.ofPrincipal(principal);
      return parseRaw(await redis.get(ticketKey(ticket, who)), who);
    },
  };
};

/** Tickets a managed device redeems with its own identity. */
export const createManagedDeviceTicket = <T extends TicketScope>(
  schema: z.ZodType<T>,
  redisKey: (digest: string) => string,
  options?: IdentityTicketOptions,
) =>
  createIdentityTicket<T, DeviceIdentity>(
    schema,
    redisKey,
    {
      // The pool kind is significant even when a workspace and user have the same id.
      ofGrant: ({ deviceId, userId, workspaceId }) => [
        deviceId,
        workspaceId ?? userId,
        workspaceId,
      ],
      ofPrincipal: ({ deviceId, sub, workspaceId }) => [deviceId, sub, workspaceId],
    },
    options,
  );

/** Tickets a person's own login redeems, on the computer the ticket was sent to. */
export const createUserTicket = <T extends { userId: string }>(
  schema: z.ZodType<T>,
  redisKey: (digest: string) => string,
  options?: IdentityTicketOptions,
) =>
  createIdentityTicket<T, { userId: string }>(
    schema,
    redisKey,
    {
      ofGrant: ({ userId }) => [userId],
      ofPrincipal: ({ userId }) => [userId],
    },
    options,
  );
