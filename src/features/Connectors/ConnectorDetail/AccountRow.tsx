'use client';

import { ActionIcon, Button, Center, DropdownMenu, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
  UserRoundIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { ICON_SIZE } from '@/const/iconSize';
import type { ConnectorLinkSummary } from '@/store/tool/slices/connector';
import { densityTokens } from '@/styles/density.stylex';

import ManageTooltip from './ManageTooltip';

const AVATAR_SIZE = 28;

const styles = stylex.create({
  glyph: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: '50%',
    color: cssVar.colorTextSecondary,
    flex: 'none',
    height: AVATAR_SIZE,
    width: AVATAR_SIZE,
  },
  row: {
    borderBlockEndColor: {
      ':last-child': 'transparent',
      'default': cssVar.colorBorderSecondary,
    },
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    minHeight: 52,
    paddingBlock: densityTokens['--lobe-density-content-gap'],
  },
});

/** The part of a connected account its row shows. */
type Account = Pick<ConnectorLinkSummary, 'name'> &
  Partial<Pick<ConnectorLinkSummary, 'profile' | 'status'>>;

/** An account without a picture keeps one shared glyph, never initials of its name. */
const AccountGlyph = () => (
  <Center {...stylex.props(styles.glyph)}>
    <Icon icon={UserRoundIcon} size={ICON_SIZE.md} />
  </Center>
);

const AccountAvatar = ({ link }: { link: Account }) =>
  link.profile?.avatar ? (
    <Avatar
      avatar={link.profile.avatar}
      brokenFallback={<AccountGlyph />}
      name={link.name}
      shape={'circle'}
      size={AVATAR_SIZE}
    />
  ) : (
    <AccountGlyph />
  );

interface AccountRowProps {
  /** The action running on this row, if any. */
  busyAction?: 'reauthorize' | 'remove';
  details: string;
  disabled: boolean;
  disabledReason?: string;
  link: Account;
  onReauthorize: () => void;
  onRemove: () => void;
  /** Absent when the account is named by its provider. */
  onRename?: () => void;
}

const AccountRow = ({
  busyAction,
  details,
  disabled,
  disabledReason,
  link,
  onReauthorize,
  onRemove,
  onRename,
}: AccountRowProps) => {
  const { t } = useTranslation('tool');
  const hasError = link.status === 'error';

  const menuItems = [
    ...(onRename
      ? [
          {
            icon: <Icon icon={PencilIcon} />,
            key: 'rename',
            label: t('connector.account.rename'),
            onClick: onRename,
          },
        ]
      : []),
    {
      icon: <Icon icon={RefreshCwIcon} />,
      key: 'reauthorize',
      label: t('connector.account.reauthorize'),
      onClick: onReauthorize,
    },
    { type: 'divider' as const },
    {
      danger: true,
      icon: <Icon icon={Trash2Icon} />,
      key: 'remove',
      label: t('connector.account.remove'),
      onClick: onRemove,
    },
  ];

  // A tap target on mobile too: no account action is hover-only.
  const moreButton = (
    <ActionIcon
      disabled={disabled}
      icon={MoreHorizontalIcon}
      loading={!hasError && !!busyAction}
      size={'small'}
      title={t('connector.account.more')}
    />
  );

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.row)}>
      <AccountAvatar link={link} />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text ellipsis strong>
          {link.name}
        </Text>
        {/* The status sits on the second line so a narrow row (with the
            Re-authorize button beside it) never truncates the name first. */}
        {(hasError || details) && (
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            {hasError && (
              <Tag color={'error'} size={'small'} style={{ flex: 'none' }}>
                {t('connector.authError')}
              </Tag>
            )}
            {details && (
              <Text ellipsis fontSize={12} type={'secondary'}>
                {details}
              </Text>
            )}
          </Flexbox>
        )}
      </Flexbox>
      {/* A broken account's next step is on the row, not behind the menu. */}
      {hasError && (
        <ManageTooltip title={disabledReason}>
          <Button
            disabled={disabled}
            loading={busyAction === 'reauthorize'}
            size={'small'}
            style={{ flex: 'none' }}
            onClick={onReauthorize}
          >
            {t('connector.account.reauthorize')}
          </Button>
        </ManageTooltip>
      )}
      <ManageTooltip title={disabledReason}>
        {disabled ? (
          moreButton
        ) : (
          <DropdownMenu items={menuItems} placement={'bottomRight'}>
            {moreButton}
          </DropdownMenu>
        )}
      </ManageTooltip>
    </Flexbox>
  );
};

export default AccountRow;
