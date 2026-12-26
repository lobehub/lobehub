import { requestHeaders } from '@/server/utils/requestScope';

import { type TrustedClientUserInfo } from './index';

/**
 * Get user info from the current session for trusted client authentication
 *
 * @returns User info or undefined if not authenticated
 */
export const getSessionUser = async (): Promise<TrustedClientUserInfo | undefined> => {
  try {
    // Dynamic import to avoid validator ESM/CJS issue during sitemap generation
    const { auth } = await import('@/auth');
    const session = await auth.api.getSession({ headers: requestHeaders() });

    if (!session?.user?.id || !session?.user?.email) {
      return undefined;
    }

    return {
      email: session.user.email,
      name: session.user.name || undefined,
      userId: session.user.id,
    };
  } catch {
    return undefined;
  }
};
