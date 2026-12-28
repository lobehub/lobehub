'use client';

import { isManagedCloudDevice } from '@lobechat/types';
import { Button, confirmModal, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';
import { useDeviceList } from '@/store/device';

import { openCodexSignInModal } from './CodexSignInModal';

const styles = stylex.create({
  row: {
    paddingBlock: '12px',
    paddingInline: '16px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
  },
});

/**
 * The person's Codex login for the cloud: who is signed in, and signing in or out. Hidden for someone
 * who has neither a login nor a cloud machine, unless `alwaysVisible`: the place it is shown needs one.
 */
const CodexLoginRow = ({ alwaysVisible }: { alwaysVisible?: boolean }) => {
  const { t } = useTranslation('chat');
  const useFetchCodexLogin = useAgentQuotaStore((s) => s.useFetchCodexLogin);
  const signOutCodex = useAgentQuotaStore((s) => s.signOutCodex);
  const status = useAgentQuotaStore(agentQuotaSelectors.codexLogin);
  useFetchCodexLogin();
  const { data: devices } = useDeviceList();

  const account = status?.account;
  if (!status) return null;
  if (!account && !alwaysVisible && !devices?.some(isManagedCloudDevice)) return null;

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

  const detail = !account
    ? t('codexLogin.row.signedOut')
    : account.expired
      ? t('codexLogin.row.expired', { account: account.email ?? 'ChatGPT' })
      : [account.email ?? 'ChatGPT', account.planTier].filter(Boolean).join(' · ');

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={12}
      justify={'space-between'}
      {...stylex.props(styles.row)}
    >
      <Flexbox gap={2} style={{ minWidth: 0 }}>
        <Text weight={500}>{t('codexLogin.row.title')}</Text>
        <Text ellipsis fontSize={13} type={'secondary'}>
          {detail}
        </Text>
      </Flexbox>
      <Flexbox horizontal gap={8} style={{ flex: 'none' }}>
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
      </Flexbox>
    </Flexbox>
  );
};

export default CodexLoginRow;
