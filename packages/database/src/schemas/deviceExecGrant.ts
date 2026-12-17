import { sql } from 'drizzle-orm';
import { index, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';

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
 */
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
    /** Who approved the grant. */
    grantedBy: text('granted_by')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),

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
  ],
);

export type DeviceExecGrantItem = typeof deviceExecGrants.$inferSelect;
export type NewDeviceExecGrant = typeof deviceExecGrants.$inferInsert;
