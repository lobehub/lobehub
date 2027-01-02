import type { DeviceGrantAction, DeviceGrantScope } from '@lobechat/types';
import { isNotNull, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { timestamps, timestamptz } from './_helpers';
import { agents } from './agent';
import { channelJobs, channels } from './channel';
import { devices } from './device';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * What a device's owner lets one other person do on it. `action` says which of
 * these: run commands on a shared workspace device (`exec`, the default
 * and the table's first use, hence its name), or have an Agent run on a
 * private one in one directory (`run`). Two more are for the screen of a
 * colleague's computer: watching it (`view`) and also using it (`control`),
 * read through `DeviceStreamGrantModel`. For a `run`, `channel_member_grants`
 * still holds the approval that covers everyone in a Channel; a row here is
 * for one person.
 *
 * Operating a device (browsing folders, a terminal) is open to every member of
 * a public workspace device, but running arbitrary commands on the machine is
 * not: the server mints the `device-exec` token the gateway requires only for
 * the device's managers (its enroller, workspace owners) or for a member with
 * an active row here. A grant names one member and one device, may expire, and
 * is revoked by stamping `revokedAt`, never deleted, so the history stays
 * auditable.
 *
 * `deviceId` is the client-visible device id (`devices.device_id`), unique per
 * workspace, not the `devices.id` row key.
 *
 * A member without a grant may ask for one: the row then starts `pending`
 * (no approver yet) and the device's managers approve it, which makes it an
 * active grant, or reject it.
 *
 * `scope` is how far the approval reaches (`DeviceGrantScope`), always within
 * what `granteeId` does on this device: one use (`once`, spent when
 * `lastUsedAt` is stamped), the run that asked (`operation`), their runs of
 * one Agent in one Channel (`channel`) or anywhere (`agent`), or everything
 * (`user`, what the migration gave the grants from before scopes).
 *
 * Which columns go with which action and scope is not enforced here:
 * `DeviceExecGrantModel` checks it (`assertDeviceGrantTarget`) on every insert.
 */

/** Lifecycle of a row: asked for, in force, or turned down. Revoking keeps `approved` and stamps `revokedAt`. */
export const DEVICE_EXEC_GRANT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type DeviceExecGrantStatus = (typeof DEVICE_EXEC_GRANT_STATUSES)[number];

/** Where a request came from, for whoever decides it. */
export interface DeviceExecRequestContext {
  /** The agent run that asked, when the request came from one. */
  operationId?: string;
  /**
   * `view` and `control` only: whose screen was asked for, and on which of their own devices. The
   * workspace's row for a computer can pass to another member; consent does not pass with it.
   */
  screen?: { ownerId: string; personalDeviceId: string };
}

export const deviceExecGrants = pgTable(
  'device_exec_grants',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    workspaceId: text('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    deviceId: varchar('device_id', { length: 64 }).notNull(),
    /** Canonical `devices.id` anchor; `SET NULL` on delete preserves grant audit history. */
    deviceUuid: uuid('device_uuid').references(() => devices.id, { onDelete: 'set null' }),
    /** What the grant allows; a reader must match it, or a `run` grant would pass for `exec`. */
    action: text('action').$type<DeviceGrantAction>().default('exec').notNull(),
    /** `run` only: the one directory it covers, as a canonical path. */
    workingDirectory: text('working_directory'),
    /** The member the grant covers. */
    granteeId: text('grantee_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    /** Who approved the grant; NULL while a request is pending. */
    grantedBy: text('granted_by').references(() => users.id, { onDelete: 'cascade' }),

    /** Pending by default, so a write that names no status approves nothing. */
    status: text('status', { enum: DEVICE_EXEC_GRANT_STATUSES }).default('pending').notNull(),
    /** Narrowest by default, so a write that names no scope never opens more than one use. */
    scope: text('scope').$type<DeviceGrantScope>().default('once').notNull(),
    /** Set only for `agent` and `channel` scope. */
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    /** Set only for `channel` scope. */
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'cascade' }),
    /**
     * The agent run that asked, NULL for a person's own command. What an
     * `operation` grant covers, and the only run that may spend its `once`
     * grant. Not a foreign key: an id that no longer resolves covers nothing.
     */
    operationId: text('operation_id'),
    /** Set only for a `run` grant of `once` scope: the Channel job waiting on the answer. */
    jobId: uuid('job_id').references(() => channelJobs.id, { onDelete: 'cascade' }),
    /** The command a request was made for, as the requester sent it (truncated). */
    requestedCommand: text('requested_command'),
    requestContext: jsonb('request_context').$type<DeviceExecRequestContext>(),

    /**
     * Why the member was granted exec, written by the approver (e.g. "deploy
     * the staging build this week"). Optional; shown when listing grants so
     * whoever reviews them later knows what each one was for.
     */
    note: text('note'),

    /** NULL = no expiry. */
    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    lastUsedAt: timestamptz('last_used_at'),

    ...timestamps,
  },
  (t) => [
    index('device_exec_grants_lookup_idx')
      .on(t.workspaceId, t.deviceId, t.granteeId)
      .where(sql`${t.revokedAt} IS NULL`),
    index('device_exec_grants_device_uuid_idx')
      .on(t.workspaceId, t.deviceUuid, t.granteeId)
      .where(sql`${t.revokedAt} IS NULL AND ${t.deviceUuid} IS NOT NULL`),
    // At most one open request per member, device and run (or job, before the run exists), so
    // concurrent asks from one run share a row while two of the member's Agents are answered apart.
    uniqueIndex('device_exec_grants_pending_run_unique')
      .on(
        t.workspaceId,
        t.deviceId,
        t.granteeId,
        t.action,
        sql`coalesce(${t.operationId}, '')`,
        sql`coalesce(${t.jobId}::text, '')`,
      )
      .where(sql`${t.status} = 'pending' AND ${t.revokedAt} IS NULL`),
    // Reverse lookups for the cascades.
    index('device_exec_grants_agent_id_idx').on(t.agentId).where(isNotNull(t.agentId)),
    index('device_exec_grants_channel_id_idx').on(t.channelId).where(isNotNull(t.channelId)),
    index('device_exec_grants_job_id_idx').on(t.jobId).where(isNotNull(t.jobId)),
  ],
);

export type DeviceExecGrantItem = typeof deviceExecGrants.$inferSelect;
export type NewDeviceExecGrant = typeof deviceExecGrants.$inferInsert;
