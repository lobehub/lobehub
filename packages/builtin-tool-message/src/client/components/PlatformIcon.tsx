'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Icon } from '@lobehub/ui';
import { DingTalk, Discord, IMessage, Lark, QQ, Slack, Telegram, WeChat } from '@lobehub/ui/icons';
import { Webhook } from 'lucide-react';
import { type ComponentType, memo } from 'react';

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

/** Brand logo of an IM platform; nothing for a platform without one. */
const PlatformIcon = memo<{ platform: string }>(({ platform }) => {
  const BrandIcon = BRAND_ICONS[platform as MessagePlatformType];

  if (BrandIcon) return <BrandIcon size={ICON_SIZE.sm} />;
  return platform === 'webhook' ? <Icon icon={Webhook} size={ICON_SIZE.sm} /> : null;
});

PlatformIcon.displayName = 'MessagePlatformIcon';

export default PlatformIcon;
