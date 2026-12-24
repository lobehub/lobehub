'use client';

import { Alert, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { WebhookDeliverTo } from '../../types';

const styles = stylex.create({
  label: {
    flex: 'none',
    inlineSize: '88px',
    fontSize: '12px',
    lineHeight: 1.6,
    color: cssVar.colorTextTertiary,
  },
  row: {
    paddingBlock: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  value: {
    overflowY: 'auto',
    minInlineSize: 0,
    maxBlockSize: '200px',
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorText,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
});

/** One labelled line of an approval card. */
export const Row = ({ children, label }: { children?: ReactNode; label: string }) => (
  <Flexbox horizontal gap={12} {...stylex.props(styles.row)}>
    <span {...stylex.props(styles.label)}>{label}</span>
    {children === undefined || children === null || children === '' ? (
      <Text style={{ fontSize: 12, lineHeight: 1.6 }} type={'secondary'}>
        --
      </Text>
    ) : (
      <div {...stylex.props(styles.value)}>{children}</div>
    )}
  </Flexbox>
);

const destinationLabel = {
  channel: 'builtins.builtin-webhook.intervention.destination.channel',
  default: 'builtins.builtin-webhook.intervention.destination.default',
  thread: 'builtins.builtin-webhook.intervention.destination.thread',
  topic: 'builtins.builtin-webhook.intervention.destination.topic',
} as const;

/** Where each run's answer goes, as an approval row value. */
export const useDestinationLabel = (allowDirect = true) => {
  const { t } = useTranslation('plugin');
  return (deliverTo: WebhookDeliverTo | undefined) =>
    t(
      deliverTo === 'channel' && allowDirect
        ? 'builtins.builtin-webhook.intervention.destination.channelOrDirect'
        : destinationLabel[deliverTo ?? 'default'],
    );
};

export const NoApprovalWarning = () => {
  const { t } = useTranslation('plugin');
  return (
    <Alert
      showIcon
      description={t('builtins.builtin-webhook.intervention.autoApproveDesc')}
      title={t('builtins.builtin-webhook.intervention.autoApproveTitle')}
      type={'warning'}
      variant={'borderless'}
    />
  );
};
