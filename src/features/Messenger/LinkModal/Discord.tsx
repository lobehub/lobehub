'use client';

import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { LinkIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

import { PlatformAvatar } from '../constants';
import { useMessengerInstallHref } from '../installHref';

interface DiscordLinkBodyProps {
  appId?: string;
  disabled?: boolean;
  /** Brand-name label (e.g. `"Discord"`) sourced from the registry. */
  name: string;
}

const DiscordLinkBody = memo<DiscordLinkBodyProps>(({ appId, disabled, name }) => {
  const { t } = useTranslation('messenger');
  const installHref = useMessengerInstallHref('discord');

  // Route Discord installs through the LobeHub install endpoint so the OAuth
  // redirect lands at our callback — we read `guild_id` straight off the
  // redirect (Discord puts it in the URL for `scope=bot` flows) and fetch
  // guild metadata via the bot token, so no `client_secret` is needed.
  // `appId` gating still surfaces "not configured" copy when no bot is
  // registered at all.
  if (!appId) {
    return (
      <>
        <Icon icon={LinkIcon} size={ICON_DISPLAY_SIZE.sm} />
        <Text strong>{t('messenger.linkModal.continueIn', { platform: name })}</Text>
        <Text type="warning">{t('messenger.discord.connectModal.notConfigured')}</Text>
      </>
    );
  }

  return (
    <>
      <PlatformAvatar platform="discord" size={64} />
      <Flexbox align="center" gap={6}>
        <Text strong style={{ fontSize: 18 }}>
          {t('messenger.discord.connectModal.title')}
        </Text>
        <Text style={{ textAlign: 'center' }} type="secondary">
          {t('messenger.discord.connectModal.description')}
        </Text>
      </Flexbox>
      <Button
        block
        disabled={disabled || !installHref}
        href={disabled ? undefined : installHref}
        size="large"
        target="_blank"
        variant="primary"
      >
        {t('messenger.discord.connectModal.inviteButton')}
      </Button>
    </>
  );
});

DiscordLinkBody.displayName = 'MessengerDiscordLinkBody';

export default DiscordLinkBody;
