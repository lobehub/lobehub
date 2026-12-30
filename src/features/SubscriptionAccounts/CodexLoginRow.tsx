'use client';

import { ActionIcon, DropdownMenu, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LogOutIcon, MoreHorizontalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import CodexLoginStatus from '@/features/CodexHostedLogin/CodexLoginStatus';
import type { CodexLoginControl } from '@/features/CodexHostedLogin/useCodexLoginControl';
import { useDensity } from '@/styles/density';

import { accountRowStyles, COLUMN_WIDTH, PROVIDER_NAME, providerAvatar } from './AccountRow';

interface CodexLoginRowProps {
  /** Under the column labels, so its cells line up with them. */
  inTable?: boolean;
  /** Mark it as the viewer's own, in a workspace. */
  isPrivate?: boolean;
  login: CodexLoginControl;
}

/**
 * The viewer's Codex login for the cloud when no listed account carries it: not
 * signed in yet, or signed in with an account that has reported no quota here.
 * It has no readings and no place in the balancing, so those columns stay empty.
 */
const CodexLoginRow = ({ inTable, isPrivate, login }: CodexLoginRowProps) => {
  const { t } = useTranslation('setting');
  const { t: tChat } = useTranslation('chat');
  const { t: tCommon } = useTranslation('common');
  const { compact, tokens } = useDensity();
  const { account } = login;

  return (
    <div {...stylex.props(accountRowStyles.layout, compact && accountRowStyles.layoutCompact)}>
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
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {account ? PROVIDER_NAME.codex : login.description}
          </Text>
        </Flexbox>
      </Flexbox>
      {inTable ? (
        <div style={{ flex: 'none', width: COLUMN_WIDTH.cloudLogin }}>
          <CodexLoginStatus login={login} />
        </div>
      ) : (
        <CodexLoginStatus login={login} />
      )}
      {account && (
        <>
          <Text
            ellipsis
            fontSize={13}
            style={{ flex: 'none', width: COLUMN_WIDTH.plan }}
            type={account.planTier ? undefined : 'secondary'}
          >
            {account.planTier || '—'}
          </Text>
          <Flexbox
            horizontal
            align={'center'}
            gap={8}
            style={{ flex: 1, minWidth: COLUMN_WIDTH.status }}
          >
            <span
              aria-hidden
              {...stylex.props(accountRowStyles.presence(cssVar.colorTextQuaternary))}
            />
            <Text ellipsis fontSize={12} type={'secondary'}>
              {t('subscriptionAccounts.status.noData')}
            </Text>
          </Flexbox>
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
      )}
      {!account && inTable && (
        <>
          <span style={{ flex: 'none', width: COLUMN_WIDTH.plan }} />
          <span style={{ flex: 1, minWidth: COLUMN_WIDTH.status }} />
          <span style={{ flex: 'none', width: COLUMN_WIDTH.quota }} />
          <span style={{ flex: 'none', width: COLUMN_WIDTH.rotation }} />
          <span style={{ flex: 'none', width: COLUMN_WIDTH.actions }} />
        </>
      )}
    </div>
  );
};

export default CodexLoginRow;
