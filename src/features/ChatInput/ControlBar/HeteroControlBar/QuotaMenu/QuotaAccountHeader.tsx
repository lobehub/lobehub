'use client';

import { displayPlanTier, type QuotaAccountIdentity } from '@lobechat/heterogeneous-agents/quota';
import { ActionIcon, Button, Flexbox, Icon, Text, usePopoverContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CalendarDaysIcon, UserRoundIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { openQuotaCalendarModal, type QuotaCalendarProvider } from '@/features/AgentQuotaCalendar';
import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';

import { openQuotaAccountManagerModal } from './QuotaAccountManagerModal';

const styles = stylex.create({
  avatar: {
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    width: '28px',
    height: '28px',
    borderRadius: '50%',
    fontSize: '12px',
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  name: { minWidth: 0, fontSize: '13px', fontWeight: 600, lineHeight: '18px' },
  plan: {
    flex: 'none',
    paddingInline: '5px',
    borderRadius: '4px',
    fontSize: '10px',
    fontWeight: 500,
    lineHeight: '16px',
    color: cssVar.colorTextSecondary,
    boxShadow: `inset 0 0 0 1px ${cssVar.colorBorder}`,
  },
});

interface QuotaAccountProps {
  snapshot: { identity?: QuotaAccountIdentity | null };
}

/**
 * Who the quota belongs to, as the panel's title: avatar, name and plan, with the
 * panel's own meta line (provider · updated · refresh) underneath.
 */
export const QuotaAccountIdentityHeader = memo<QuotaAccountProps & { meta: ReactNode }>(
  ({ meta, snapshot }) => {
    const { t } = useTranslation('chat');
    const identity = snapshot.identity;
    const name = identity?.displayName || identity?.email;
    const initial = name?.trim().charAt(0).toUpperCase();

    return (
      <Flexbox horizontal align={'center'} flex={1} gap={10} style={{ minWidth: 0 }}>
        <span aria-hidden {...stylex.props(styles.avatar)}>
          {initial || <Icon icon={UserRoundIcon} />}
        </span>
        <Flexbox gap={1} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text ellipsis className={stylex.props(styles.name).className}>
              {name || t('heteroAgent.claudeQuota.accounts')}
            </Text>
            {identity?.planTier && (
              <span {...stylex.props(styles.plan)}>{displayPlanTier(identity)}</span>
            )}
          </Flexbox>
          {meta}
        </Flexbox>
      </Flexbox>
    );
  },
);

QuotaAccountIdentityHeader.displayName = 'QuotaAccountIdentityHeader';

/**
 * The account's entries on the panel's title row: its usage calendar and the
 * full account manager (mode / rotation / per-account controls).
 */
export const QuotaAccountActions = memo<
  QuotaAccountProps & {
    /** Bound execution device the panel samples; the manager checks logins there, not here. */
    deviceId?: string;
    provider: QuotaCalendarProvider;
  }
>(({ deviceId, snapshot, provider }) => {
  const { t } = useTranslation('chat');
  const agentId = useAgentId();
  // Only rendered inside the quota popover; hand off to each modal without
  // leaving the popover open underneath it.
  const { close } = usePopoverContext();

  const openManager = useCallback(() => {
    if (!agentId) return;
    close();
    openQuotaAccountManagerModal(agentId, { deviceId });
  }, [agentId, close, deviceId]);

  if (!agentId) return null;

  return (
    <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
      <ActionIcon
        icon={CalendarDaysIcon}
        size={'small'}
        title={t('heteroAgent.claudeQuota.calendar.entry')}
        onClick={() => {
          close();
          openQuotaCalendarModal({
            externalAccountId: snapshot.identity?.externalAccountId,
            provider,
          });
        }}
      />
      {/*
       * The account manager edits provider-blind agent bindings and runtime
       * routing only honors them for claude-code, so offering it from another
       * provider's panel could pin a foreign account onto Claude runs. Until
       * management and routing are provider-scoped end to end, the other
       * providers get a calendar-only header.
       */}
      {provider === 'claude-code' && (
        <Button size={'small'} variant={'secondary'} onClick={openManager}>
          {t('heteroAgent.claudeQuota.manage.entry')}
        </Button>
      )}
    </Flexbox>
  );
});

QuotaAccountActions.displayName = 'QuotaAccountActions';
