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
