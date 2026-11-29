import { randomBytes } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import { account, managedChatQuotas, users } from '@lobechat/database/schemas';
import { hashPassword } from 'better-auth/crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createNanoId } from '@/database/utils/idGenerator';

const parseEmail = (value?: string) => z.email().parse(value?.trim().toLowerCase());
const parseCount = (value?: string) =>
  z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(2_147_483_647))
    .parse(value);

const createUser = async (db: LobeChatDatabase, email: string, remaining: number, name: string) => {
  const userId = `user_${createNanoId(27)()}`;
  const initialPassword = randomBytes(24).toString('base64url');
  const password = await hashPassword(initialPassword);

  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({ email, fullName: name, id: userId, normalizedEmail: email, role: 'user' });
    await tx.insert(account).values({
      accountId: userId,
      id: createNanoId(12)(),
      password,
      providerId: 'credential',
      updatedAt: new Date(),
      userId,
    });
    await tx.insert(managedChatQuotas).values({ remaining, userId });
  });

  console.info(JSON.stringify({ email, initialPassword, remaining, userId }));
};

const setRemaining = async (db: LobeChatDatabase, email: string, remaining: number) => {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);
  if (!user) throw new Error('There is no account with that email address.');

  await db
    .insert(managedChatQuotas)
    .values({ remaining, userId: user.id })
    .onConflictDoUpdate({ set: { remaining }, target: managedChatQuotas.userId });
  console.info(JSON.stringify({ email, remaining, userId: user.id }));
};

const main = async () => {
  const [op, emailArg, countArg, ...nameParts] = process.argv.slice(2);
  if (op !== 'create' && op !== 'set' && op !== 'list') {
    throw new Error(
      'Usage: managedChat create <email> <count> [name] | set <email> <count> | list',
    );
  }
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before running this command.');

  const { getServerDB } = await import('@/database/core/db-adaptor');
  const db = await getServerDB();
  if (op === 'list') {
    const accounts = await db
      .select({ email: users.email, remaining: managedChatQuotas.remaining, userId: users.id })
      .from(users)
      .leftJoin(managedChatQuotas, eq(users.id, managedChatQuotas.userId))
      .orderBy(users.email);
    console.table(accounts.map((user) => ({ ...user, remaining: user.remaining ?? 0 })));
    return;
  }

  const email = parseEmail(emailArg);
  const remaining = parseCount(countArg);
  if (op === 'set') return setRemaining(db, email, remaining);

  return createUser(db, email, remaining, nameParts.join(' ').trim() || email);
};

main().then(
  () => process.exit(0),
  (error: unknown) => {
    if (error instanceof z.ZodError) {
      console.error('Use a valid email and a whole number between 0 and 2147483647.');
    } else if (error instanceof Error && !('cause' in error)) {
      console.error(error.message);
    } else {
      console.error(
        'Database operation failed. Check the connection, migration, and account email.',
      );
    }
    process.exit(1);
  },
);
