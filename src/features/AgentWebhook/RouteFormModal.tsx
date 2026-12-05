'use client';

import {
  type InboundWebhookItem,
  type InboundWebhookRouteItem,
  WEBHOOK_ROUTE_INSTRUCTIONS_MAX,
} from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  type ModalInstance,
  Select,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { t as translate } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { inboundWebhookService } from '@/services/inboundWebhook';

import ChannelPicker, { type RouteChannelOption } from './ChannelPicker';
import { useWebhookDeliveryTargets, webhookDeliveryTargets } from './deliveryTargets';
import FormField from './FormField';
import { firstAvailableThreadId, routeTargetKey, takenRouteTargets } from './routeTarget';

interface RouteFormProps {
  agentId: string;
  /** The webhook the route belongs to. */
  item: InboundWebhookItem;
  onSaved: (item: InboundWebhookItem) => void;
  /** Edit this route; absent: add one. */
  route?: InboundWebhookRouteItem;
}

const RouteForm = ({ agentId, item, onSaved, route }: RouteFormProps) => {
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  const { targets } = useWebhookDeliveryTargets(agentId);
  const channels = targets.data?.channels ?? [];
  const loading = targets.data === undefined && !targets.error;
  const taken = takenRouteTargets(item, route);

  const [channel, setChannel] = useState<RouteChannelOption | undefined>(
    route ? { id: route.channelId, title: route.channelTitle } : undefined,
  );
  const [threadId, setThreadId] = useState<string | undefined>(route?.threadId ?? undefined);
  const [instructions, setInstructions] = useState(route?.instructions ?? '');
  const [saving, setSaving] = useState(false);
  // Missing answers are named when the form is submitted, not while it is still being filled in.
  const [submitted, setSubmitted] = useState(false);
  /** Save failure, shown above the submit button: the modal stays open with what was typed. */
  const [error, setError] = useState<InlineErrorState | null>(null);

  const enabled = route?.enabled ?? true;
  const selectedChannel = channels.find((entry) => entry.channelId === channel?.id);
  const showThreadPicker = !!selectedChannel && selectedChannel.threads.length > 0;
  const keepUnlistedThread =
    !!threadId &&
    (!selectedChannel || !selectedChannel.threads.some((entry) => entry.threadId === threadId));
  const missingChannel = submitted && !channel;
  const missingInstructions = submitted && !instructions.trim();

  const pickChannel = (next: RouteChannelOption) => {
    if (next.id === channel?.id) return;
    setChannel(next);
    if (route && next.id === route.channelId) {
      setThreadId(route.threadId ?? undefined);
      return;
    }
    const target = channels.find((entry) => entry.channelId === next.id);
    setThreadId(target ? firstAvailableThreadId(target, taken) : undefined);
  };

  const submit = async () => {
    setSubmitted(true);
    if (!channel || !instructions.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await inboundWebhookService.upsertRoute(item.id, {
        channelId: channel.id,
        enabled,
        instructions: instructions.trim(),
        ...(route && { id: route.id }),
        ...(threadId && { threadId }),
      });
      onSaved(result.item);
      toast.success(t(route ? 'webhook.route.form.saved' : 'webhook.route.form.added'));
      close();
    } catch (err) {
      console.error(err);
      setError(toInlineError(t('webhook.route.form.saveFailed'), err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={20}>
      <FormField
        error={missingChannel ? t('webhook.route.form.channel.required') : undefined}
        label={t('webhook.route.form.channel.label')}
        hint={
          !showThreadPicker && keepUnlistedThread
            ? t('webhook.route.form.thread.hint', {
                thread: route?.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
              })
            : t('webhook.route.form.channel.hint')
        }
      >
        <ChannelPicker
          channels={channels}
          error={targets.error}
          invalid={missingChannel}
          loading={loading}
          taken={taken}
          value={channel}
          onChange={pickChannel}
          onRetry={() => {
            void webhookDeliveryTargets.revalidate(agentId);
          }}
        />
        {showThreadPicker && (
          <Select
            aria-label={t('webhook.delivery.thread')}
            value={threadId ?? 'timeline'}
            options={[
              {
                disabled: taken.has(routeTargetKey(selectedChannel.channelId)),
                label: t('webhook.delivery.timeline'),
                value: 'timeline',
              },
              ...(keepUnlistedThread && threadId
                ? [
                    {
                      label: route?.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
                      value: threadId,
                    },
                  ]
                : []),
              ...selectedChannel.threads.map((thread) => ({
                disabled: taken.has(routeTargetKey(selectedChannel.channelId, thread.threadId)),
                label: thread.title?.trim() || t('webhook.delivery.untitledThread'),
                value: thread.threadId,
              })),
            ]}
            onChange={(value) => {
              if (!value) return;
              setThreadId(value === 'timeline' ? undefined : value);
            }}
          />
        )}
      </FormField>
      <FormField
        error={missingInstructions ? t('webhook.route.form.instructions.required') : undefined}
        hint={t('webhook.route.form.instructions.hint')}
        label={t('webhook.route.form.instructions.label')}
      >
        <TextArea
          aria-invalid={missingInstructions || undefined}
          autoSize={{ maxRows: 8, minRows: 3 }}
          maxLength={WEBHOOK_ROUTE_INSTRUCTIONS_MAX}
          placeholder={t('webhook.route.form.instructions.placeholder')}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </FormField>
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      <Button block loading={saving} variant={'primary'} onClick={submit}>
        {t(route ? 'webhook.form.save' : 'webhook.route.form.add')}
      </Button>
    </Flexbox>
  );
};

/** Add a Channel route to a webhook, or edit one; `onSaved` gets the webhook with the change. */
export const openWebhookRouteModal = (props: RouteFormProps): ModalInstance =>
  createModal({
    content: <RouteForm {...props} />,
    footer: null,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate(props.route ? 'webhook.route.form.editTitle' : 'webhook.route.form.addTitle', {
      ns: 'agent',
    }),
    width: 'min(90vw, 520px)',
  });
