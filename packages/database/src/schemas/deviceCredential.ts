import { isNull } from 'drizzle-orm';
import { index, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz } from './_helpers';
import { devices } from './device';
import { users } from './user';

/**
 * Long-lived, revocable device credentials for unattended servers — both
 * user-owned headless machines (e.g. a personal Hetzner box shared to a
 * workspace) and workspace-owned team servers.
 *
 * The plaintext secret is returned once at issuance; only its hash is stored
 * here. Exchanging `{ deviceId, secret }` mints a short-lived canonical device
 * gateway ticket without coupling the daemon to a human OIDC refresh token.
 */
export const deviceCredentials = pgTable(
  'device_credentials',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    deviceUuid: uuid('device_uuid')
      .references(() => devices.id, { onDelete: 'cascade' })
      .notNull(),
    /** Hex SHA-256 digest of the issued device secret. */
    secretHash: text('secret_hash').notNull(),
    label: text('label'),

    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastUsedAt: timestamptz('last_used_at'),
    expiresAt: timestamptz('expires_at'),
    revokedAt: timestamptz('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id, { onDelete: 'set null' }),

    createdAt: createdAt(),
  },
  (t) => [index('device_credentials_active_idx').on(t.deviceUuid).where(isNull(t.revokedAt))],
);

export type DeviceCredentialItem = typeof deviceCredentials.$inferSelect;
export type NewDeviceCredential = typeof deviceCredentials.$inferInsert;
