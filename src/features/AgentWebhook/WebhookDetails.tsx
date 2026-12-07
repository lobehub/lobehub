'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import { createModal, Flexbox, type ModalInstance, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { densityTokens } from '@/styles/density.stylex';

import CloseOnNavigate from './CloseOnNavigate';
import RouteList from './RouteList';
import UsageGuide from './UsageGuide';

const styles = stylex.create({
  instructions: {
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  value: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

const Section = ({ children, label }: { children: ReactNode; label: string }) => (
  <Flexbox gap={8}>
    <Text weight={500}>{label}</Text>
    {children}
  </Flexbox>
);

interface WebhookDetailsProps {
  agentId?: string;
  item: InboundWebhookItem;
  /** The webhook after a route change made here, for the list to patch its row. */
  onChange: (item: InboundWebhookItem) => void;
}

/**
 * Everything about a webhook that is read rather than scanned: the URL to hand out, the task each
 * call carries, the Channel routes it fans out to, and how to call it. Off the list so the list
 * stays one line per webhook.
 */
const WebhookDetails = ({ agentId, item: initial, onChange }: WebhookDetailsProps) => {
  const { t } = useTranslation('agent');
  const channelsEnabled = useChannelsEnabled();
  // Route changes update the list's row; the open modal follows them here.
  const [item, setItem] = useState(initial);
  const resolvedAgentId = agentId || item.agent?.id || '';
  const canAddRoute =
    channelsEnabled && item.source.kind === 'generic' && item.canConfigure && !!resolvedAgentId;

  const handleRouteChange = (next: InboundWebhookItem) => {
    setItem(next);
    onChange(next);
  };

  return (
    <Flexbox gap={20}>
      {item.endpoint && (
        <Section label={t('webhook.endpoint.label')}>
          <CopyableLabel
            wrap
            className={stylex.props(styles.value).className}
            value={item.endpoint}
          />
        </Section>
      )}
      {item.instructions && (
        <Section label={t('webhook.details.instructions')}>
          <span {...stylex.props(styles.instructions)}>{item.instructions}</span>
        </Section>
      )}
      {channelsEnabled && (
        <RouteList
          showEmpty
          agentId={resolvedAgentId}
          canAdd={canAddRoute}
          item={item}
          onChange={handleRouteChange}
        />
      )}
      {item.endpoint && (
        <Section label={t('webhook.actions.usage')}>
          <UsageGuide endpoint={item.endpoint} />
        </Section>
      )}
    </Flexbox>
  );
};

export const openWebhookDetailsModal = (
  props: WebhookDetailsProps & { title: string },
): ModalInstance =>
  createModal({
    content: (
      <CloseOnNavigate>
        <WebhookDetails agentId={props.agentId} item={props.item} onChange={props.onChange} />
      </CloseOnNavigate>
    ),
    footer: null,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: props.title,
    width: 'min(90vw, 640px)',
  });
