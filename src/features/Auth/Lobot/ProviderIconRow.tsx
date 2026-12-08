'use client';

import { Button, Divider, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AuthIcons from '@/components/AuthIcons';
import InlineErrorText from '@/components/InlineErrorText';

import { getProviderLabel, getProviderName } from '../SignIn/SignInEmailStep';
import { useSocialSignIn } from '../SignIn/useSocialSignIn';

interface ProviderIconRowProps {
  /** The sign-up form's terms gate: a provider sign-up asks for the same consent. */
  continueWithAgreement: (action: () => void) => void;
}

/**
 * One row of equal-width provider buttons that show only the provider logo, with an "or"
 * divider before the email form. The full "Continue with …" label is the tooltip and the
 * accessible name.
 */
const ProviderIconRow = memo<ProviderIconRowProps>(({ continueWithAgreement }) => {
  const { t } = useTranslation('auth');
  const {
    handleSocialSignIn,
    oAuthSSOProviders,
    serverConfigInit,
    socialErrorProvider,
    socialLoading,
  } = useSocialSignIn({ spm: 'lobot_signup.social.click' });

  if (!serverConfigInit || oAuthSSOProviders.length === 0) return null;

  return (
    <Flexbox gap={12} style={{ marginBlockEnd: 16 }}>
      <Flexbox horizontal gap={8}>
        {oAuthSSOProviders.map((provider) => {
          const label = getProviderLabel(provider, t);

          return (
            <Tooltip key={provider} title={label}>
              <Button
                aria-label={label}
                disabled={!!socialLoading && socialLoading !== provider}
                htmlType="button"
                icon={<Icon icon={AuthIcons(provider, '1.25em')} />}
                loading={socialLoading === provider}
                size="large"
                style={{ flex: 1, minWidth: 0 }}
                variant="secondary"
                onClick={() =>
                  continueWithAgreement(() => {
                    void handleSocialSignIn(provider);
                  })
                }
              />
            </Tooltip>
          );
        })}
      </Flexbox>
      {socialErrorProvider && (
        <InlineErrorText>
          {t('betterAuth.signin.socialFailed', { provider: getProviderName(socialErrorProvider) })}
        </InlineErrorText>
      )}
      <Divider style={{ marginBlock: 4 }}>
        <Text fontSize={12} type={'secondary'}>
          {t('betterAuth.signin.orContinueWith')}
        </Text>
      </Divider>
    </Flexbox>
  );
});

ProviderIconRow.displayName = 'ProviderIconRow';

export default ProviderIconRow;
