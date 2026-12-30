'use client';

import { ActionIcon, DropdownMenu, Flexbox, Icon, Text } from '@lobehub/ui';
import { LogOutIcon, MoreHorizontalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import CodexLoginTag from '@/features/CodexHostedLogin/CodexLoginTag';
import type { CodexLoginControl } from '@/features/CodexHostedLogin/useCodexLoginControl';
import { useDensity } from '@/styles/density';

import { COLUMN_WIDTH, PROVIDER_NAME, providerAvatar } from './AccountRow';

interface CodexLoginRowProps {
  /** Mark it as the viewer's own, in a workspace. */
  isPrivate?: boolean;
  login: CodexLoginControl;
}

/**
 * The viewer's Codex login for the cloud when no listed account carries it: not
 * signed in yet, or signed in with an account that has reported no quota here.
 * It has no readings and no place in the balancing, so those columns stay empty.
 */
const CodexLoginRow = ({ isPrivate, login }: CodexLoginRowProps) => {
  const { t } = useTranslation('setting');
  const { t: tChat } = useTranslation('chat');
  const { t: tCommon } = useTranslation('common');
  const { compact, tokens } = useDensity();
  const { account } = login;

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={16}
      paddingBlock={compact ? 6 : 12}
      paddingInline={12}
    >
      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        style={{ flex: 2, minWidth: COLUMN_WIDTH.account }}
      >
        <span style={{ display: 'flex', flex: 'none' }}>
          {providerAvatar('codex', tokens.iconBox)}
        </span>
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text ellipsis weight={500}>
              {account ? (account.email ?? 'ChatGPT') : PROVIDER_NAME.codex}
            </Text>
            {account && isPrivate && <PrivateLockIcon />}
            {account && <CodexLoginTag login={login} />}
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {account ? PROVIDER_NAME.codex : login.description}
          </Text>
        </Flexbox>
      </Flexbox>
      {account ? (
        <>
          <Text
            ellipsis
            fontSize={13}
            style={{ flex: 'none', width: COLUMN_WIDTH.plan }}
            type={account.planTier ? undefined : 'secondary'}
          >
            {account.planTier || '—'}
          </Text>
          <Text
            ellipsis
            fontSize={12}
            style={{ flex: 1, minWidth: COLUMN_WIDTH.status }}
            type={'secondary'}
          >
            {t('subscriptionAccounts.status.noData')}
          </Text>
          <span style={{ flex: 'none', width: COLUMN_WIDTH.quota }} />
          <span style={{ flex: 'none', width: COLUMN_WIDTH.rotation }} />
          <Flexbox horizontal style={{ flex: 'none', width: COLUMN_WIDTH.actions }}>
            <DropdownMenu
              placement={'bottomRight'}
              items={[
                {
                  icon: <Icon icon={LogOutIcon} />,
                  key: 'signOutCloud',
                  label: tChat('codexLogin.signOut.menu'),
                  onClick: login.signOut,
                },
              ]}
            >
              <ActionIcon icon={MoreHorizontalIcon} size={'small'} title={tCommon('more')} />
            </DropdownMenu>
          </Flexbox>
        </>
      ) : (
        <Flexbox horizontal style={{ flex: 'none' }}>
          {login.actions}
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default CodexLoginRow;
