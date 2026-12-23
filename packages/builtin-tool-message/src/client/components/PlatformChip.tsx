'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Icon } from '@lobehub/ui';
import { DingTalk, Discord, IMessage, Lark, QQ, Slack, Telegram, WeChat } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Webhook } from 'lucide-react';
import { type ComponentType, memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { MessagePlatformType } from '../../types';

/**
 * Brand logos per platform, matching the agent channel settings. Feishu and
 * Lark share one logo; the custom webhook is not a brand and takes a glyph.
 */
const BRAND_ICONS: Partial<Record<MessagePlatformType, ComponentType<{ size?: number }>>> = {
  dingtalk: DingTalk.Color,
  discord: Discord.Color,
  feishu: Lark.Color,
  imessage: IMessage.Color,
  lark: Lark.Color,
  qq: QQ.Color,
  slack: Slack.Color,
  telegram: Telegram.Color,
  wechat: WeChat.Color,
};

const styles = stylex.create({
  chip: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: 999,
    color: cssVar.colorText,
    display: 'inline-flex',
    flexShrink: 0,
    fontSize: 12,
    gap: 4,
    lineHeight: '20px',
    marginInlineStart: 6,
    paddingBlock: 0,
    paddingInline: 8,
    whiteSpace: 'nowrap',
  },
  // The logos are drawn edge to edge; this keeps them from crowding the label.
  logo: { display: 'inline-flex', flexShrink: 0 },
});

/** Logo + localized name of an IM platform, e.g. "[飞书 logo] 飞书". */
const PlatformChip = memo<{ platform: string }>(({ platform }) => {
  const { t } = useTranslation('plugin');
  const BrandIcon = BRAND_ICONS[platform as MessagePlatformType];

  return (
    <span {...stylex.props(styles.chip)}>
      <span {...stylex.props(styles.logo)}>
        {BrandIcon ? (
          <BrandIcon size={ICON_SIZE.sm} />
        ) : platform === 'webhook' ? (
          <Icon icon={Webhook} size={ICON_SIZE.sm} />
        ) : null}
      </span>
      {t(`builtins.lobe-message.platform.${platform}`, { defaultValue: platform })}
    </span>
  );
});

PlatformChip.displayName = 'MessagePlatformChip';

export default PlatformChip;
