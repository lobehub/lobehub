'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Center, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type LucideIcon, TimerOffIcon, TriangleAlertIcon } from 'lucide-react';
import React, { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  tile: {
    // ICON_DISPLAY_SIZE.lg, matching the app tiles on the consent page.
    width: '48px',
    height: '48px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface ClientProps {
  error: {
    /** `expired` for an authorization that can only be started over; `error` otherwise. */
    kind?: 'error' | 'expired';
    message?: string;
    messageKey?: string;
    title?: string;
    titleKey?: string;
    values?: Record<string, string>;
  };
  /** Details and the way out, under the message. */
  extra?: ReactNode;
}

const ICONS: Record<'error' | 'expired', LucideIcon> = {
  error: TriangleAlertIcon,
  expired: TimerOffIcon,
};

/** Why the authorization page cannot be shown, in the same frame as the consent page. */
const ConsentClientError = memo<ClientProps>(({ error, extra }) => {
  const { t } = useTranslation('oauth');

  const title = error.titleKey
    ? t(error.titleKey as any, { ...error.values, defaultValue: error.titleKey })
    : error.title;
  const message = error.messageKey
    ? t(error.messageKey as any, { ...error.values, defaultValue: error.messageKey })
    : error.message;

  return (
    <Flexbox
      align={'center'}
      gap={16}
      role={'alert'}
      style={{ paddingBlock: 8 }}
      width={'min(100%,400px)'}
    >
      <Center {...stylex.props(styles.tile)}>
        <Icon icon={ICONS[error.kind ?? 'error']} size={ICON_SIZE.xxl} />
      </Center>
      <Flexbox align={'center'} gap={6}>
        <Text as={'h1'} fontSize={20} style={{ margin: 0, textAlign: 'center' }} weight={600}>
          {title}
        </Text>
        {message && (
          <Text fontSize={14} style={{ lineHeight: 1.6, textAlign: 'center' }} type={'secondary'}>
            {message}
          </Text>
        )}
      </Flexbox>
      {extra}
    </Flexbox>
  );
});

ConsentClientError.displayName = 'ConsentClientError';

export default ConsentClientError;
