import { sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { timestamps, timestamptz } from './_helpers';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * Who may run commands (`lh device exec`) on a shared workspace device.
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
 */

/** Lifecycle of a row: asked for, in force, or turned down. Revoking keeps `approved` and stamps `revokedAt`. */
export const DEVICE_EXEC_GRANT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type DeviceExecGrantStatus = (typeof DEVICE_EXEC_GRANT_STATUSES)[number];

/** Where a request came from, for whoever decides it. */
export interface DeviceExecRequestContext {
  /** The agent run that asked, when the request came from one. */
  operationId?: string;
}

export const deviceExecGrants = pgTable(
  'device_exec_grants',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    workspaceId: text('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),
    deviceId: varchar('device_id', { length: 64 }).notNull(),
    /** The member allowed to exec. */
    granteeId: text('grantee_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    /** Who approved the grant; NULL while a request is pending. */
    grantedBy: text('granted_by').references(() => users.id, { onDelete: 'cascade' }),

    status: text('status', { enum: DEVICE_EXEC_GRANT_STATUSES }).default('approved').notNull(),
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
    // At most one open request per member and device, so concurrent asks share one row.
    uniqueIndex('device_exec_grants_pending_unique')
      .on(t.workspaceId, t.deviceId, t.granteeId)
      .where(sql`${t.status} = 'pending' AND ${t.revokedAt} IS NULL`),
  ],
);

export type DeviceExecGrantItem = typeof deviceExecGrants.$inferSelect;
export type NewDeviceExecGrant = typeof deviceExecGrants.$inferInsert;
