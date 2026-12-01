import { boolean, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { timestamps, varchar255 } from './_helpers';
import { devices } from './device';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * A named set of devices an agent can run on (its `agencyConfig.devicePoolId`)
 * instead of one bound device: each run picks an online, unpaused member by
 * priority and load. A workspace pool is shared by every member and managed by
 * workspace admins; a personal pool (`workspace_id IS NULL`) belongs to its
 * creator and holds their personal devices.
 */
export const agentDevicePools = pgTable(
  'agent_device_pools',
  {
    id: uuid('id').defaultRandom().primaryKey(),

    /**
     * The member who created the pool: attribution only. A workspace pool
     * outlives its creator (the user cascade clears this column); a personal
     * pool is deleted with its owner's account.
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    name: varchar255('name').notNull(),
    description: text('description'),

    ...timestamps,
  },
  (t) => [
    index('agent_device_pools_user_id_idx').on(t.userId),
    index('agent_device_pools_workspace_id_idx').on(t.workspaceId),
  ],
);

export type NewAgentDevicePool = typeof agentDevicePools.$inferInsert;
export type AgentDevicePoolItem = typeof agentDevicePools.$inferSelect;

/**
 * One device in a pool. Removing the device removes its membership. Being
 * offline does not: online state lives in the device gateway and is read at
 * scheduling time. A `paused` device stays listed but is never picked.
 */
export const agentDevicePoolMembers = pgTable(
  'agent_device_pool_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),

    poolId: uuid('pool_id')
      .references(() => agentDevicePools.id, { onDelete: 'cascade' })
      .notNull(),
    /** The device row (`devices.id`). */
    deviceId: uuid('device_id')
      .references(() => devices.id, { onDelete: 'cascade' })
      .notNull(),

    /** The member who added the device: attribution only, cleared when they leave. */
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    /** Lower = preferred among the online devices of the pool. */
    priority: integer('priority').notNull().default(0),
    paused: boolean('paused').notNull().default(false),

    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_device_pool_members_pool_device_unique').on(t.poolId, t.deviceId),
    index('agent_device_pool_members_device_id_idx').on(t.deviceId),
    index('agent_device_pool_members_user_id_idx').on(t.userId),
    index('agent_device_pool_members_workspace_id_idx').on(t.workspaceId),
  ],
);

export type NewAgentDevicePoolMember = typeof agentDevicePoolMembers.$inferInsert;
export type AgentDevicePoolMemberItem = typeof agentDevicePoolMembers.$inferSelect;
