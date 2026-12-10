import { type BetterAuthOptions } from 'better-auth/minimal';

import { LOBE_LOCALE_COOKIE } from '@/const/locale';
import { appEnv } from '@/envs/app';
import {
  type ExistingAccountEmailLocale,
  getExistingAccountEmailTemplate,
} from '@/libs/better-auth/email-templates/existing-account';
import { EmailService } from '@/server/services/email';
import { parseBrowserLanguage } from '@/utils/locale';

type SecondaryStorage = NonNullable<BetterAuthOptions['secondaryStorage']>;
type OnExistingUserSignUp = NonNullable<
  NonNullable<BetterAuthOptions['emailAndPassword']>['onExistingUserSignUp']
>;

/**
 * At most one notice per account in this window, so repeated sign-up attempts with the same
 * email (a user retrying, or someone abusing the form) cannot flood the owner's inbox.
 */
export const EXISTING_USER_SIGN_UP_NOTICE_WINDOW_SECONDS = 15 * 60;

const getNoticeKey = (userId: string) => `existing-user-sign-up-notice:${userId}`;

const resolveEmailLocale = (request?: Request): ExistingAccountEmailLocale => {
  if (!request) return 'en-US';

  // Locale codes such as `zh-CN` are cookie-safe, so the raw value needs no decoding.
  const cookieLocale = request.headers
    .get('cookie')
    ?.split(';')
    .map((part) => part.trim().split('='))
    .find(([name]) => name === LOBE_LOCALE_COOKIE)?.[1];
  const locale = cookieLocale || parseBrowserLanguage(request.headers);

  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
};

/**
 * With email verification required, Better Auth answers a sign-up for an existing email with
 * the same "verification email sent" response as a new account, so the page never reveals
 * which emails are registered. Without this hook no email went out at all, and the owner
 * waited for a verification email that never came. This tells them to sign in instead.
 */
export const createExistingUserSignUpNotifier =
  (secondaryStorage?: SecondaryStorage): OnExistingUserSignUp =>
  async ({ user }, request) => {
    const noticeKey = getNoticeKey(user.id);
    let claimed = false;

    try {
      const signInUrl = new URL('/signin', appEnv.APP_URL);
      signInUrl.searchParams.set('email', user.email);

      const template = getExistingAccountEmailTemplate({
        emailVerified: user.emailVerified,
        locale: resolveEmailLocale(request),
        signInUrl: signInUrl.toString(),
      });

      if (secondaryStorage) {
        // get + set rather than `increment`: the Redis storage keeps counters under a separate
        // namespace that `delete` cannot reach, and the marker must be freed on a failed send.
        // Two simultaneous attempts may both pass; that costs one extra email, not a flood.
        if (await secondaryStorage.get(noticeKey)) return;
        await secondaryStorage.set(noticeKey, '1', EXISTING_USER_SIGN_UP_NOTICE_WINDOW_SECONDS);
        claimed = true;
      }

      await new EmailService().sendMail({ to: user.email, ...template });
    } catch (error) {
      /**
       * Better Auth may await this hook inside the sign-up request. A failure must not turn the
       * generic success response into an error, which would reveal that the email exists.
       */
      console.error(
        `[Better Auth] Failed to send the existing-account sign-up notice to user ${user.id}:`,
        error,
      );
      // Free the window so the owner's next attempt can still get the notice.
      if (claimed) await Promise.resolve(secondaryStorage?.delete(noticeKey)).catch(() => {});
    }
  };
