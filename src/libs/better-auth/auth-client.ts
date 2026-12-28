import { passkeyClient } from '@better-auth/passkey/client';
import { CLIENT_VERSION_HEADER, CURRENT_VERSION } from '@lobechat/const';
import {
  adminClient,
  emailOTPClient,
  inferAdditionalFields,
  magicLinkClient,
} from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

import { type auth } from '@/auth';
import { PASSKEY_RP_HEADER } from '@/libs/better-auth/constants';

export const {
  changeEmail,
  linkSocial,
  accountInfo,
  emailOtp,
  getSession,
  listAccounts,
  passkey,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  signIn,
  signOut,
  signUp,
  unlinkAccount,
  useListPasskeys,
  useSession,
} = createAuthClient({
  fetchOptions: {
    headers: {
      [CLIENT_VERSION_HEADER]: CURRENT_VERSION,
      [PASSKEY_RP_HEADER]: 'current',
    },
  },
  plugins: [
    adminClient(),
    emailOTPClient(),
    inferAdditionalFields<typeof auth>(),
    // Always include magicLinkClient - server will reject if not enabled
    magicLinkClient(),
    passkeyClient(),
  ],
});

/**
 * Sign in with a passkey bound to the deployment's legacy RP ID. A browser prompt offers the
 * passkeys of one RP ID only, so this needs a prompt of its own. The RP is named by a header, and
 * the plugin takes no per-call headers for the request that starts the prompt, hence the client.
 *
 * Also returns the browser's response, which names the passkey used so that it can be replaced.
 */
export const signInWithLegacyPasskey = () =>
  createAuthClient({
    fetchOptions: {
      headers: { [CLIENT_VERSION_HEADER]: CURRENT_VERSION, [PASSKEY_RP_HEADER]: 'legacy' },
    },
    plugins: [passkeyClient()],
  }).signIn.passkey({ returnWebAuthnResponse: true });
