import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';

import { getPasskeyRelyingParty } from '@/business/server/passkey';
import { appEnv } from '@/envs/app';
import { authEnv } from '@/envs/auth';
import { normalizeOrigin } from '@/libs/better-auth/utils/config';
import { parseSSOProviders } from '@/libs/better-auth/utils/server';
import { isTrustedClientEnabled } from '@/libs/trusted-client';
import { type GlobalServerConfig } from '@/types/serverConfig';

const getBetterAuthSSOProviders = () => {
  return parseSSOProviders(authEnv.AUTH_SSO_PROVIDERS);
};

export const getServerAuthConfig = (): GlobalServerConfig => {
  return {
    aiProvider: {},
    appOrigin: normalizeOrigin(appEnv.APP_URL),
    disableEmailPassword: authEnv.AUTH_DISABLE_EMAIL_PASSWORD,
    enableBusinessFeatures: ENABLE_BUSINESS_FEATURES,
    enableEmailVerification: authEnv.AUTH_EMAIL_VERIFICATION,
    enableLegacyPasskey: !!getPasskeyRelyingParty()?.legacyRpID,
    enableMagicLink: authEnv.AUTH_ENABLE_MAGIC_LINK,
    enableMarketTrustedClient: isTrustedClientEnabled(),
    oAuthSSOProviders: getBetterAuthSSOProviders(),
    telemetry: {},
  };
};
