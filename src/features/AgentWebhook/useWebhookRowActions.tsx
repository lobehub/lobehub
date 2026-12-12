'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import { confirmModal, copyToClipboard, toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { inboundWebhookService } from '@/services/inboundWebhook';

import { openWebhookDeliveriesModal } from './DeliveryLog';
import { openWebhookKeyModal } from './KeyReveal';
import { openWebhookDetailsModal } from './WebhookDetails';
import { openWebhookFormModal } from './WebhookFormModal';

export interface WebhookRowCallbacks {
  /** The agent the rows belong to, when the page is one agent's; otherwise each row's own. */
  agentId?: string;
  onChange: (item: InboundWebhookItem) => void;
  onRemoved: (id: string) => void;
}

/**
 * Everything a webhook row can do, behind its switch and its "…" menu. The list keeps one line per
 * webhook; the URL, the task, the routes and how to call it open in a modal on request.
 */
export const useWebhookRowActions = (
  item: InboundWebhookItem,
  { agentId: pageAgentId, onChange, onRemoved }: WebhookRowCallbacks,
) => {
  const { t } = useTranslation('agent');
  const [pendingActive, setPendingActive] = useState<boolean>();
  const [testing, setTesting] = useState(false);
  const name = item.name?.trim() || t('webhook.defaultName');
  // A row arrives without its agent when the viewer cannot see that agent.
  const agentId = pageAgentId ?? item.agent?.id ?? '';
  const active = pendingActive ?? item.status !== 'paused';

  const setActive = async (next: boolean) => {
    setPendingActive(next);
    try {
      onChange(await inboundWebhookService.update(item.id, { paused: !next }));
      toast.success(t(next ? 'webhook.resumed' : 'webhook.paused'));
    } catch {
      toast.error(t('webhook.updateFailed'));
    } finally {
      setPendingActive(undefined);
    }
  };

  const openDeliveries = () =>
    openWebhookDeliveriesModal({ agentId, title: name, webhookId: item.id });

  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await inboundWebhookService.sendTest(item.id);
      if (result.accepted) {
        toast.success(t('webhook.test.sent'));
        // The call it made is the first thing to look at.
        openDeliveries();
      } else toast.error(t(result.status === 409 ? 'webhook.test.paused' : 'webhook.test.failed'));
    } catch {
      toast.error(t('webhook.test.failed'));
    } finally {
      setTesting(false);
    }
  };

  const copyEndpoint = async () => {
    if (!item.endpoint) return;
    try {
      await copyToClipboard(item.endpoint);
      toast.success(t('webhook.endpoint.copied'));
    } catch {
      toast.error(t('copyFail', { ns: 'common' }));
    }
  };

  const openDetails = () => openWebhookDetailsModal({ agentId, item, onChange, title: name });

  const edit = () => openWebhookFormModal({ agentId, item, onSaved: onChange });

  const rotate = () =>
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.rotate.content'),
      okButtonProps: { danger: true },
      okText: t('webhook.rotate.ok'),
      onOk: async () => {
        try {
          const rotated = await inboundWebhookService.rotateToken(item.id);
          onChange(rotated.item);
          if (rotated.item.endpoint)
            openWebhookKeyModal({ endpoint: rotated.item.endpoint, secret: rotated.secret });
        } catch {
          toast.error(t('webhook.updateFailed'));
        }
      },
      title: t('webhook.rotate.title'),
    });

  const remove = () =>
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.delete.content', { name }),
      okButtonProps: { danger: true },
      okText: t('webhook.delete.ok'),
      onOk: async () => {
        try {
          await inboundWebhookService.delete(item.id);
          onRemoved(item.id);
          toast.success(t('webhook.delete.done'));
        } catch {
          toast.error(t('webhook.delete.failed'));
        }
      },
      title: t('webhook.delete.title'),
    });

  return {
    active,
    copyEndpoint,
    edit,
    openDeliveries,
    openDetails,
    remove,
    rotate,
    sendTest,
    setActive,
    switching: pendingActive !== undefined,
    testing,
  };
};
