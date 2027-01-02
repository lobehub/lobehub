'use client';

import { Button, Flexbox, Icon, QRCode, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LinkIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

import { buildTelegramDeepLink, PlatformAvatar } from '../constants';

const styles = stylex.create({
  qrIconOverlay: {
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: '50%',
    insetInlineStart: '50%',
    transform: 'translate(-50%, -50%)',
    borderWidth: '3px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBgContainer,
    borderRadius: '50%',
    lineHeight: 0,
  },
  qrWrap: {
    position: 'relative',
    padding: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '16px',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
});

interface TelegramLinkBodyProps {
  botUsername?: string;
  disabled?: boolean;
  /** Brand-name label (e.g. `"Telegram"`) sourced from the registry. */
  name: string;
}

const TelegramLinkBody = memo<TelegramLinkBodyProps>(({ botUsername, disabled, name }) => {
  const { t } = useTranslation('messenger');

  if (!botUsername) {
    return (
      <>
        <Icon icon={LinkIcon} size={ICON_DISPLAY_SIZE.sm} />
        <Text strong>{t('messenger.linkModal.continueIn', { platform: name })}</Text>
        <Text type="warning">{t('messenger.linkModal.notConfigured')}</Text>
      </>
    );
  }

  const deepLink = buildTelegramDeepLink(botUsername);

  return (
    <>
      <div {...stylex.props(styles.qrWrap)}>
        <QRCode bordered={false} size={200} value={deepLink} />
        <div {...stylex.props(styles.qrIconOverlay)}>
          <PlatformAvatar platform="telegram" size={44} />
        </div>
      </div>
      <Flexbox align="center" gap={6}>
        <Text strong style={{ fontSize: 18 }}>
          {t('messenger.linkModal.continueIn', { platform: name })}
        </Text>
        <Text style={{ textAlign: 'center' }} type="secondary">
          {t('messenger.linkModal.scanHint', { platform: name })}
        </Text>
      </Flexbox>
      <Button
        block
        disabled={disabled}
        href={disabled ? undefined : deepLink}
        size="large"
        target="_blank"
        variant="primary"
      >
        {t('messenger.linkModal.openCta', { platform: name })}
      </Button>
    </>
  );
});

TelegramLinkBody.displayName = 'MessengerTelegramLinkBody';

export default TelegramLinkBody;
