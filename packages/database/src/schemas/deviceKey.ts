import { index, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt } from './_helpers';
import { users } from './user';

/**
 * The public keys of devices that joined enhanced account security. The private key never leaves
 * the device (see `packages/device-key`).
 *
 * Only the API service in Go reads and writes both tables (`go/pkg/api/devicekey`), so there is no
 * model for them here.
 *
 * A row is one key, not one device: two apps on a phone each have a key of their own, while all
 * apps on a computer share one. That is also why it is no column of `devices`, whose ids differ
 * between the apps and workspaces of one computer.
 */
export const deviceKeys = pgTable(
  'device_keys',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),

    /** `ES256`, the only one so far */
    algorithm: varchar('algorithm', { length: 20 }).notNull(),
    /** Uncompressed P-256 point, base64url */
    publicKey: text('public_key').notNull(),

    /** What the device says about itself. Nobody has checked it, except that it has the key. */
    name: text('name').notNull(),
    /** 'darwin' | 'win32' | 'linux', later phones too */
    platform: varchar('platform', { length: 20 }).notNull(),
    /** 'hardware' | 'system' | 'file' */
    level: varchar('level', { length: 20 }).notNull(),
    /** Why the level is not 'hardware' */
    degradedReason: varchar('degraded_reason', { length: 64 }),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('device_keys_user_id_public_key_unique').on(table.userId, table.publicKey),
  ],
);

/** What a device has to sign to register its key. Deleted when it is used. */
export const deviceKeyChallenges = pgTable(
  'device_key_challenges',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),

    /** 32 random bytes, base64url */
    challenge: text('challenge').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),

    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('device_key_challenges_challenge_unique').on(table.challenge),
    index('device_key_challenges_user_id_idx').on(table.userId),
  ],
);

export type DeviceKeyItem = typeof deviceKeys.$inferSelect;
