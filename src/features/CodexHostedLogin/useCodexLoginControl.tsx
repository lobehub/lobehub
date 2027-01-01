import type { CodexHostedLoginAccount } from '@lobechat/types';
import { Button, confirmModal, toast } from '@lobehub/ui';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';

import { openCodexSignInModal } from './CodexSignInModal';

export interface CodexLoginControl {
  /** The account signed in, `null` when there is none. */
  account: CodexHostedLoginAccount | null;
  /** Sign in, sign in again or sign out, whichever the login needs. */
  actions: ReactNode;
  /** The account, or what signing in gives. */
  description: string;
  /** Ask, then sign out. */
  signOut: () => void;
}

/** The person's Codex login for the cloud. Undefined until it is known, and when it cannot be read. */
export const useCodexLoginControl = (enabled = true): CodexLoginControl | undefined => {
  const { t } = useTranslation('chat');
  const useFetchCodexLogin = useAgentQuotaStore((s) => s.useFetchCodexLogin);
  const signOutCodex = useAgentQuotaStore((s) => s.signOutCodex);
  const status = useAgentQuotaStore(agentQuotaSelectors.codexLogin);
  useFetchCodexLogin(enabled);

  if (!enabled || !status) return undefined;
  const { account } = status;

  const signOut = () =>
    confirmModal({
      content: t('codexLogin.signOut.desc'),
      okButtonProps: { danger: true },
      okText: t('codexLogin.signOut.action'),
      onOk: async () => {
        try {
          await signOutCodex();
        } catch {
          toast.error(t('codexLogin.signOut.failed'));
        }
      },
      title: t('codexLogin.signOut.title'),
    });

  return {
    account,
    actions: (
      <>
        {account && (
          <Button variant={'secondary'} onClick={signOut}>
            {t('codexLogin.signOut.action')}
          </Button>
        )}
        {(!account || account.expired) && (
          <Button variant={'primary'} onClick={openCodexSignInModal}>
            {t(account ? 'codexLogin.signInAgain' : 'codexLogin.signIn')}
          </Button>
        )}
      </>
    ),
    description: !account
      ? t('codexLogin.row.signedOut')
      : account.expired
        ? t('codexLogin.row.expired', { account: account.email ?? 'ChatGPT' })
        : [account.email ?? 'ChatGPT', account.planTier].filter(Boolean).join(' · '),
    signOut,
  };
};
