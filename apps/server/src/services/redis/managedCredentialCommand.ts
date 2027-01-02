import { z } from 'zod';

import { RedisKeys } from '@/server/modules/Redis';

import { createManagedDeviceTicket, createUserTicket } from './managedDeviceTicket';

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
  /** Device pool scope when distinct from the run's workspace (e.g. personal device in a workspace run). */
  deviceScope: z.enum(['personal', 'workspace']).optional(),
  key: z.string().min(1),
  operationId: id,
  sandbox: z.boolean(),
  sandboxNetwork: z.boolean(),
  topicId: id,
  userId: id,
  workspaceId: id.optional(),
});
export type ManagedCredentialCommandInput = z.infer<typeof commandSchema>;

export const managedCredentialCommand = createManagedDeviceTicket(
  commandSchema,
  RedisKeys.agentRun.managedCredentialCommand,
);

/** The same on a computer the run's requester connected themselves, redeemed with their login. */
export const ownCredentialCommand = createUserTicket(
  commandSchema,
  RedisKeys.agentRun.ownCredentialCommand,
);

const runSchema = z.strictObject({
  deviceId: z.string().min(1).max(64),
  operationId: id,
  /** The run's own workspace: a workspace run may use the requester's personal device. */
  runWorkspaceId: id.optional(),
  userId: id,
  /** The workspace the device belongs to; absent for a personal device. */
  workspaceId: id.optional(),
});
export type ManagedCredentialRunInput = z.infer<typeof runSchema>;

/** A whole external agent run on a managed device, which redeems its environment once. */
export const managedCredentialRun = createManagedDeviceTicket(
  runSchema,
  RedisKeys.agentRun.managedCredentialRun,
);

/** The same on a computer the run's requester connected themselves, redeemed with their login. */
export const ownCredentialRun = createUserTicket(runSchema, RedisKeys.agentRun.ownCredentialRun);

const HAND_EXEC_ENV_TTL_MS = 4 * 60 * 60 * 1000;

const handExecEnvSchema = z.strictObject({
  agentType: id,
  deviceId: z.string().min(1).max(64),
  operationId: id,
  /** The run's own workspace: a workspace run may use the requester's personal Hand device. */
  runWorkspaceId: id.optional(),
  userId: id,
  /** The workspace the Hand device belongs to; absent for a personal device. */
  workspaceId: id.optional(),
});
export type HandExecEnvTicketInput = z.infer<typeof handExecEnvSchema>;

/**
 * Brain-Hand exec env ticket for a managed cloud Hand device. Only references enter Redis;
 * redemption re-checks live operation status and `heteroHand` binding on every call.
 */
export const managedHandExecEnv = createManagedDeviceTicket(
  handExecEnvSchema,
  RedisKeys.agentRun.managedHandExecEnv,
  { ttlMs: HAND_EXEC_ENV_TTL_MS },
);

/** Brain-Hand exec env ticket for a Hand computer the run's requester connected themselves. */
export const ownHandExecEnv = createUserTicket(
  handExecEnvSchema,
  RedisKeys.agentRun.ownHandExecEnv,
  { ttlMs: HAND_EXEC_ENV_TTL_MS },
);
