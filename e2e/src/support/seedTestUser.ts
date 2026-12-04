import { randomBytes } from 'node:crypto';

import bcrypt from 'bcryptjs';

import { DEFAULT_PREFERENCE } from '../../../packages/const/src/user';
import { WHATS_NEW_SLUGS } from '../../../src/features/WhatsNew/slugs';

const runId = process.env.E2E_RUN_ID || process.env.GITHUB_RUN_ID || 'local';
const workerId = process.env.CUCUMBER_WORKER_ID || process.env.E2E_WORKER_ID || 'local';
const testScope = runId === 'local' ? workerId : `${runId}_${workerId}`;
const workerSuffix = testScope.replaceAll(/[^\w-]/g, '_');
const isParallelWorker = workerSuffix !== 'local';

// Test user credentials - these are used for e2e testing only
export const TEST_USER = {
  email: isParallelWorker ? `e2e-test+${workerSuffix}@lobehub.com` : 'e2e-test@lobehub.com',
  fullName: isParallelWorker ? `E2E Test User ${workerSuffix}` : 'E2E Test User',
  id: isParallelWorker ? `user_e2e_test_user_${workerSuffix}` : 'user_e2e_test_user_001',
  password: 'TestPassword123!',
  username: isParallelWorker ? `e2e_test_user_${workerSuffix}` : 'e2e_test_user',
};

/**
 * Create a bcrypt password hash
 * Better Auth supports bcrypt for passwords migrated from Clerk
 */
async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

/**
 * Seed test user into the database for e2e testing
 * This function connects directly to PostgreSQL and creates the necessary records
 */
export async function seedTestUser(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    console.log('⚠️ DATABASE_URL not set, skipping test user seeding');
    return;
  }

  // Dynamic import pg to avoid bundling issues
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: databaseUrl });

  try {
    await client.connect();
    console.log('🔌 Connected to database for test user seeding');

    const now = new Date().toISOString();
    // Use fixed account ID to avoid conflicts when multiple workers run concurrently
    const accountId = isParallelWorker
      ? `e2e_test_account_${workerSuffix}`
      : 'e2e_test_account_001';

    // Use upsert to handle concurrent worker execution
    // Insert user or do nothing if already exists (handles all unique constraints)
    const passwordHash = await hashPassword(TEST_USER.password);

    // Use ON CONFLICT DO NOTHING to handle all unique constraint conflicts
    // This is safe because we're using fixed test user credentials
    // Set onboarding as completed to skip onboarding flow in tests
    const onboarding = JSON.stringify({ finishedAt: now, version: 1 });
    // The scenarios act as a returning user, so every What's New announcement is
    // already seen: its modal opens on first load once the user has conversations,
    // and its mask would swallow every click a scenario makes. The rest is the
    // default a user row gets when the app creates it.
    const preference = JSON.stringify({
      ...DEFAULT_PREFERENCE,
      guide: { ...DEFAULT_PREFERENCE.guide, whatsNew: [...WHATS_NEW_SLUGS] },
    });

    await client.query(
      `INSERT INTO users (id, email, normalized_email, username, full_name, email_verified, onboarding, created_at, updated_at, last_active_at, preference)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, $9)
       ON CONFLICT (id) DO UPDATE SET onboarding = $7, updated_at = $8, preference = $9`,
      [
        TEST_USER.id,
        TEST_USER.email,
        TEST_USER.email.toLowerCase(),
        TEST_USER.username,
        TEST_USER.fullName,
        true, // email_verified
        onboarding,
        now,
        preference,
      ],
    );

    // Create account record with password (for credential login)
    await client.query(
      `INSERT INTO accounts (id, user_id, account_id, provider_id, password, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       ON CONFLICT (id) DO UPDATE SET account_id = EXCLUDED.account_id, password = EXCLUDED.password`,
      [
        accountId,
        TEST_USER.id,
        TEST_USER.id, // Better Auth credentials belong to the local user ID, not the email
        'credential', // provider_id
        passwordHash,
        now,
      ],
    );

    console.log('✅ Test user seeded successfully');
    console.log(`   Email: ${TEST_USER.email}`);
    console.log(`   Password: ${TEST_USER.password}`);
  } catch (error) {
    console.error('❌ Failed to seed test user:', error);
    throw error;
  } finally {
    await client.end();
  }
}

export async function createTestSession(): Promise<string | null> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    console.log('⚠️ DATABASE_URL not set, cannot create test session');
    return null;
  }

  await seedTestUser();

  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: databaseUrl });

  try {
    await client.connect();

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const sessionId = randomBytes(9).toString('base64url');
    const sessionToken = randomBytes(24).toString('base64url');

    await client.query(
      `INSERT INTO auth_sessions (id, token, user_id, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)`,
      [sessionId, sessionToken, TEST_USER.id, expiresAt.toISOString(), now.toISOString()],
    );

    return sessionToken;
  } finally {
    await client.end();
  }
}

/**
 * Clean up test user data after tests
 */
export async function cleanupTestUser(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    return;
  }

  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: databaseUrl });

  try {
    await client.connect();

    // Delete sessions first (foreign key)
    await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [TEST_USER.id]);

    // Delete accounts (foreign key)
    await client.query('DELETE FROM accounts WHERE user_id = $1', [TEST_USER.id]);

    // Delete user
    await client.query('DELETE FROM users WHERE id = $1', [TEST_USER.id]);

    console.log('🧹 Test user cleaned up');
  } catch (error) {
    console.error('❌ Failed to cleanup test user:', error);
  } finally {
    await client.end();
  }
}
