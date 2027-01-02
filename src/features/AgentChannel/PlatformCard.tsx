'use client';

import { Block, Flexbox, Tag, Text, useTheme } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { BOT_RUNTIME_STATUSES, type BotRuntimeStatus } from '@/types/botRuntimeStatus';

import { type ChannelPlatformDefinition, getPlatformIcon } from './const';
import { usePlatformName } from './usePlatformName';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    alignItems: 'stretch',

    minHeight: '104px',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-content-gap'],

    transition: 'transform 0.18s, box-shadow 0.18s, border-color 0.18s',

    transform: { 'default': null, ':hover': 'translateY(-1px)' },
    boxShadow: { 'default': null, ':hover': '0 4px 12px rgb(0 0 0 / 6%)' },
  },
  description: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,

    lineHeight: 1.5,
  },
  statusDot: {
    flexShrink: 0,

    width: '8px',
    height: '8px',
    borderRadius: '50%',

    backgroundColor: cssVar.colorSuccess,
    backgroundImage: 'none',
    boxShadow: `0 0 0 1px ${cssVar.colorBgContainer}`,
  },
  titleRow: {
    width: '100%',
    minWidth: 0,
  },
  trailing: {
    flexShrink: 0,
  },
});

interface PlatformCardProps {
  onSelect: (id: string) => void;
  platform: ChannelPlatformDefinition;
  /** Live runtime status of this platform's bot, when one is configured. */
  status?: BotRuntimeStatus;
}

/** One channel platform: icon, name, plan / coming-soon badges, runtime status and description. */
const PlatformCard = memo<PlatformCardProps>(({ onSelect, platform, status }) => {
  const { t } = useTranslation(['agent', 'common']);
  const theme = useTheme();
  const getPlatformName = usePlatformName();

  const getPlatformDescription = (id: string, name: string) => {
    switch (id) {
      case 'dingtalk': {
        return t('channel.platform.dingtalk.description');
      }
      case 'discord': {
        return t('channel.platform.discord.description');
      }
      case 'feishu': {
        return t('channel.platform.feishu.description');
      }
      case 'imessage': {
        return t('channel.platform.imessage.description');
      }
      case 'lark': {
        return t('channel.platform.lark.description');
      }
      case 'line': {
        return t('channel.platform.line.description');
      }
      case 'qq': {
        return t('channel.platform.qq.description');
      }
      case 'slack': {
        return t('channel.platform.slack.description');
      }
      case 'telegram': {
        return t('channel.platform.telegram.description');
      }
      case 'wechat': {
        return t('channel.platform.wechat.description');
      }
      case 'webhook': {
        return t('channel.platform.webhook.description');
      }
      case 'wecom': {
        return t('channel.platform.wecom.description');
      }
      case 'whatsapp': {
        return t('channel.platform.whatsapp.description');
      }
      default: {
        return t('channel.platform.default.description', { name });
      }
    }
  };

  const getStatusColor = (status?: BotRuntimeStatus) => {
    switch (status) {
      case BOT_RUNTIME_STATUSES.connected: {
        return theme.colorSuccess;
      }
      case BOT_RUNTIME_STATUSES.failed: {
        return theme.colorError;
      }
      case BOT_RUNTIME_STATUSES.queued:
      case BOT_RUNTIME_STATUSES.starting: {
        return theme.colorInfo;
      }
      case BOT_RUNTIME_STATUSES.dormant:
      case BOT_RUNTIME_STATUSES.sleeping: {
        return theme.colorWarning;
      }
      case BOT_RUNTIME_STATUSES.disconnected: {
        return theme.colorTextQuaternary;
      }
      default: {
        return undefined;
      }
    }
  };

  const getStatusTitle = (status?: BotRuntimeStatus) => {
    switch (status) {
      case BOT_RUNTIME_STATUSES.connected: {
        return t('channel.connectSuccess');
      }
      case BOT_RUNTIME_STATUSES.failed: {
        return t('channel.connectFailed');
      }
      case BOT_RUNTIME_STATUSES.queued: {
        return t('channel.connectQueued');
      }
      case BOT_RUNTIME_STATUSES.starting: {
        return t('channel.connectStarting');
      }
      case BOT_RUNTIME_STATUSES.dormant: {
        return t('channel.statusDormant');
      }
      case BOT_RUNTIME_STATUSES.sleeping: {
        return t('channel.statusSleeping');
      }
      case BOT_RUNTIME_STATUSES.disconnected: {
        return t('channel.runtimeDisconnected');
      }
      default: {
        return undefined;
      }
    }
  };

  const PlatformIcon = getPlatformIcon(platform.name);
  const ColorIcon =
    PlatformIcon && 'Color' in PlatformIcon ? (PlatformIcon as any).Color : PlatformIcon;
  const runtimeStatus = platform.comingSoon ? undefined : status;
  const statusColor = getStatusColor(runtimeStatus);
  const statusTitle = getStatusTitle(runtimeStatus);
  const displayName = getPlatformName(platform);
  const description = getPlatformDescription(platform.id, displayName);

  return (
    <Block
      clickable
      className={stylex.props(styles.card).className}
      variant={'outlined'}
      onClick={() => onSelect(platform.id)}
    >
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.titleRow).className}
        gap={8}
      >
        {ColorIcon && <ColorIcon size={ICON_SIZE.xxl} />}
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} weight={600}>
          {displayName}
        </Text>
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.trailing).className}
          gap={4}
        >
          {platform.comingSoon && (
            <Tag size={'small'} style={{ marginInlineEnd: 0 }}>
              {t('channel.comingSoon')}
            </Tag>
          )}
          {platform.access?.requiredPlan === 'paid' && (
            <Tag color="gold" size={'small'} style={{ marginInlineEnd: 0 }}>
              {platform.access.rolloutMode === 'notice'
                ? t('channel.paidFeature.noticeBadge')
                : t('channel.paidFeature.badge')}
            </Tag>
          )}
          {runtimeStatus && (
            <div {...sx(styles.statusDot, { background: statusColor })} title={statusTitle} />
          )}
        </Flexbox>
      </Flexbox>
      <Text className={stylex.props(styles.description).className} fontSize={12} type={'secondary'}>
        {description}
      </Text>
    </Block>
  );
});

PlatformCard.displayName = 'PlatformCard';

export default PlatformCard;
