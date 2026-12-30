import type { WorkingDirEntry } from '@lobechat/types';
import { isNull, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { timestamps, timestamptz } from './_helpers';
import { devices } from './device';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * Space-level authorization binding a canonical `devices` row into a workspace.
 *
 * Separates transport identity (one `Device`, one gateway connection) from
 * workspace visibility and directory boundaries:
 * - A `user`-owned device may hold active bindings into any workspace its owner
 *   belongs to (revoked atomically when the owner leaves that workspace).
 * - A `workspace`-owned device holds at most one binding, locked to its owning
 *   workspace, and is never bound outward.
 *
 * `legacyDeviceId` preserves historical per-workspace derived `device_id`
 * strings so existing `boundDeviceId`, Channel, and `device_exec_grants`
 * references keep resolving transparently across the single-connection rollout.
 */
export const deviceWorkspaceBindings = pgTable(
  'device_workspace_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    deviceUuid: uuid('device_uuid')
      .references(() => devices.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id')
      .references(() => workspaces.id, { onDelete: 'cascade' })
      .notNull(),

    /** `'private'` = only `grantedBy` sees/uses it in this workspace; `'public'` = all members. */
    visibility: text('visibility', { enum: ['private', 'public'] })
      .default('private')
      .notNull(),
    /** Member who attached/authorized the device in this workspace (owner for user-owned devices). */
    grantedBy: text('granted_by')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),

    /** Optional workspace-local alias (overrides the device's default friendlyName in this space). */
    displayName: text('display_name'),
    /**
     * Explicit directory allowlist enforced for calls arriving through this
     * binding. `NULL` means no extra narrowing beyond the device's registered
     * working directories (the default for `'private'` bindings).
     */
    allowedWorkingDirs: jsonb('allowed_working_dirs').$type<string[] | null>(),
    /** Workspace-scoped working directories visible and browsable in this workspace. */
    workingDirs: jsonb('working_dirs').$type<WorkingDirEntry[]>().default([]).notNull(),

    /** Historical workspace-scoped `devices.device_id` mapped onto `deviceUuid`. */
    legacyDeviceId: varchar('legacy_device_id', { length: 64 }),

    /**
     * Opaque revision token rotated on every visibility, allowlist, or revoke
     * change so live terminal grants (`deviceGrantRevision`) invalidate at once.
     */
    revision: text('revision').notNull(),

    revokedAt: timestamptz('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id, { onDelete: 'set null' }),

    ...timestamps,
  },
  (t) => [
    uniqueIndex('device_ws_bindings_active_unique')
      .on(t.deviceUuid, t.workspaceId)
      .where(isNull(t.revokedAt)),
    index('device_ws_bindings_ws_lookup_idx')
      .on(t.workspaceId, t.visibility, t.grantedBy)
      .where(isNull(t.revokedAt)),
    uniqueIndex('device_ws_bindings_legacy_id_idx')
      .on(t.workspaceId, t.legacyDeviceId)
      .where(sql`${t.legacyDeviceId} IS NOT NULL AND ${t.revokedAt} IS NULL`),
    index('device_ws_bindings_device_uuid_idx').on(t.deviceUuid).where(isNull(t.revokedAt)),
  ],
);

export type DeviceWorkspaceBindingItem = typeof deviceWorkspaceBindings.$inferSelect;
export type NewDeviceWorkspaceBinding = typeof deviceWorkspaceBindings.$inferInsert;
