import { eq } from 'drizzle-orm';

import { account } from '@/database/schemas/betterAuth';
import { serverDB } from '@/database/server';

/**
 * Whether the user can sign in with a password, i.e. owns a credential account with a password.
 */
export const hasPasswordSignIn = async (userId: string): Promise<boolean> => {
  const accounts = await serverDB
    .select({
      password: account.password,
      providerId: account.providerId,
    })
    .from(account)
    .where(eq(account.userId, userId));

  return accounts.some(
    (a) => a.providerId === 'credential' && typeof a.password === 'string' && a.password.length > 0,
  );
};
