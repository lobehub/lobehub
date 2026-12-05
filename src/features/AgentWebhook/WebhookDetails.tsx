'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import {
  ActionIcon,
  confirmModal,
  createModal,
  Flexbox,
  type ModalInstance,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Trash2Icon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import { ChannelTargetLink } from '@/features/Automations/ChannelTarget';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { densityTokens } from '@/styles/density.stylex';

import CloseOnNavigate from './CloseOnNavigate';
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
  item: InboundWebhookItem;
  /** The webhook after a change made here (a route removed), for the list to patch its row. */
  onChange: (item: InboundWebhookItem) => void;
}

/**
 * Everything about a webhook that is read rather than scanned: the URL to hand out, the task each
 * call carries, the Channel routes it fans out to, and how to call it. Off the list so the list
 * stays one line per webhook.
 */
const WebhookDetails = ({ item: initial, onChange }: WebhookDetailsProps) => {
  const { t } = useTranslation('agent');
  // Route removal updates the list's row; the open modal follows it here.
  const [item, setItem] = useState(initial);

  const removeRoute = (routeId: string) =>
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.routes.removeContent'),
      okButtonProps: { danger: true },
      okText: t('webhook.routes.remove'),
      onOk: async () => {
        try {
          const next = await inboundWebhookService.removeRoute(item.id, routeId);
          setItem(next);
          onChange(next);
        } catch {
          toast.error(t('webhook.updateFailed'));
        }
      },
      title: t('webhook.routes.removeTitle'),
    });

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
      {item.routes && item.routes.length > 0 && (
        <Section label={t('webhook.details.routes')}>
          <Flexbox gap={6}>
            {item.routes.map((route) => (
              <Flexbox
                horizontal
                align={'center'}
                gap={8}
                key={route.id}
                title={route.instructions}
              >
                <ChannelTargetLink
                  visible={
                    route.channelTitle === null
                      ? null
                      : {
                          id: route.channelId,
                          projectId: route.projectId,
                          threadId: route.threadId,
                          threadTitle: route.threadTitle,
                          title: route.channelTitle,
                        }
                  }
                />
                <Tag>{t(route.enabled ? 'webhook.routes.active' : 'webhook.routes.inactive')}</Tag>
                {item.canConfigure && (
                  <ActionIcon
                    icon={Trash2Icon}
                    size={'small'}
                    title={t('webhook.routes.remove')}
                    onClick={() => removeRoute(route.id)}
                  />
                )}
              </Flexbox>
            ))}
          </Flexbox>
        </Section>
      )}
      {item.endpoint && (
        <Section label={t('webhook.actions.usage')}>
          <UsageGuide endpoint={item.endpoint} />
        </Section>
      )}
    </Flexbox>
  );
};

/** Whether a webhook has anything for the details modal to show. */
export const hasWebhookDetails = (item: InboundWebhookItem) =>
  !!item.endpoint || !!item.instructions || (item.routes?.length ?? 0) > 0;

export const openWebhookDetailsModal = (
  props: WebhookDetailsProps & { title: string },
): ModalInstance =>
  createModal({
    content: (
      <CloseOnNavigate>
        <WebhookDetails item={props.item} onChange={props.onChange} />
      </CloseOnNavigate>
    ),
    footer: null,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: props.title,
    width: 'min(90vw, 640px)',
  });
