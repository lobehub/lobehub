'use client';

import {
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookChannelRouteInput,
  type InboundWebhookItem,
  type InboundWebhookRouteItem,
  WEBHOOK_ROUTE_INSTRUCTIONS_MAX,
  webhookRouteMode,
} from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  type ModalInstance,
  Segmented,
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
import {
  type DraftRouteMeta,
  firstAvailableThreadId,
  routeTargetKey,
  takenRouteTargets,
} from './routeTarget';

interface BaseRouteFormProps {
  agentId: string;
  /** Edit this route; absent: add one. */
  route?: InboundWebhookRouteItem;
}

interface PersistedRouteFormProps extends BaseRouteFormProps {
  /** The webhook the route belongs to. */
  item: InboundWebhookItem;
  onSaved: (item: InboundWebhookItem) => void;
}

interface DraftRouteFormProps extends BaseRouteFormProps {
  /** Unsaved routes on a webhook being created. */
  existingRoutes: InboundWebhookRouteItem[];
  onDraftSaved: (input: InboundWebhookChannelRouteInput, meta: DraftRouteMeta) => void;
}

type RouteFormProps = PersistedRouteFormProps | DraftRouteFormProps;

const RouteForm = (props: RouteFormProps) => {
  const { agentId, route } = props;
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  const { targets } = useWebhookDeliveryTargets(agentId);
  const channels = targets.data?.channels ?? [];
  const directChannel = targets.data?.directChannel;
  const loading = targets.data === undefined && !targets.error;
  const existingRoutes = 'item' in props ? props.item.routes : props.existingRoutes;
  const taken = takenRouteTargets({ routes: existingRoutes }, route);

  const [channel, setChannel] = useState<RouteChannelOption | undefined>(
    route
      ? {
          id: route.channelId,
          isDirect: route.isDirect || route.channelId === INBOUND_WEBHOOK_DIRECT_CHANNEL,
          title: route.channelTitle,
        }
      : undefined,
  );
  const [threadId, setThreadId] = useState<string | undefined>(route?.threadId ?? undefined);
  const [mode, setMode] = useState(webhookRouteMode(route ?? {}));
  const [instructions, setInstructions] = useState(route?.instructions ?? '');
  const [saving, setSaving] = useState(false);
  // Missing answers are named when the form is submitted, not while it is still being filled in.
  const [submitted, setSubmitted] = useState(false);
  /** Save failure, shown above the submit button: the modal stays open with what was typed. */
  const [error, setError] = useState<InlineErrorState | null>(null);

  const enabled = route?.enabled ?? true;
  const selectedChannel = channel?.isDirect
    ? undefined
    : channels.find((entry) => entry.channelId === channel?.id);
  const showThreadPicker = !!selectedChannel && selectedChannel.threads.length > 0;
  const keepUnlistedThread =
    !!threadId &&
    (!selectedChannel || !selectedChannel.threads.some((entry) => entry.threadId === threadId));
  const missingChannel = submitted && !channel;
  const missingCondition = mode === 'conditional' && !instructions.trim();

  const pickChannel = (next: RouteChannelOption) => {
    if (next.id === channel?.id && !!next.isDirect === !!channel?.isDirect) return;
    setChannel(next);
    if (next.isDirect) {
      setThreadId(undefined);
      return;
    }
    if (route && next.id === route.channelId) {
      setThreadId(route.threadId ?? undefined);
      return;
    }
    const target = channels.find((entry) => entry.channelId === next.id);
    setThreadId(target ? firstAvailableThreadId(target, taken) : undefined);
  };

  const submit = async () => {
    setSubmitted(true);
    if (!channel || missingCondition) return;
    setSaving(true);
    setError(null);
    try {
      const input: InboundWebhookChannelRouteInput = {
        channelId: channel.id,
        enabled,
        fallback: mode === 'fallback',
        instructions: mode === 'conditional' ? instructions.trim() : '',
        ...(route && { id: route.id }),
        ...(threadId && { threadId }),
      };
      if ('item' in props) {
        const result = await inboundWebhookService.upsertRoute(props.item.id, input);
        props.onSaved(result.item);
        toast.success(t(route ? 'webhook.route.form.saved' : 'webhook.route.form.added'));
      } else {
        const selectedThread = selectedChannel?.threads.find(
          (entry) => entry.threadId === threadId,
        );
        const threadTitle = selectedThread
          ? selectedThread.title
          : route && route.threadId === threadId
            ? route.threadTitle
            : null;
        props.onDraftSaved(input, {
          channelTitle: channel.title,
          ...(channel.isDirect ? { isDirect: true } : {}),
          threadTitle,
        });
      }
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
            : t('webhook.route.form.channel.unifiedHint')
        }
      >
        <ChannelPicker
          channels={channels}
          directChannel={directChannel}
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
        hint={mode === 'fallback' && t('webhook.route.mode.fallbackHint')}
        label={t('webhook.route.mode.label')}
      >
        <Segmented
          block
          aria-label={t('webhook.route.mode.label')}
          value={mode}
          options={[
            { label: t('webhook.route.mode.conditional'), value: 'conditional' },
            { label: t('webhook.route.mode.always'), value: 'always' },
            { label: t('webhook.route.mode.fallback'), value: 'fallback' },
          ]}
          onChange={(value) => setMode(value as typeof mode)}
        />
      </FormField>
      {mode === 'conditional' && (
        <FormField
          label={t('webhook.route.form.instructions.label')}
          error={
            submitted && missingCondition
              ? t('webhook.route.form.instructions.required')
              : undefined
          }
        >
          <TextArea
            aria-invalid={submitted && missingCondition}
            aria-label={t('webhook.route.form.instructions.label')}
            autoSize={{ maxRows: 8, minRows: 3 }}
            maxLength={WEBHOOK_ROUTE_INSTRUCTIONS_MAX}
            placeholder={t('webhook.route.form.instructions.placeholder')}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </FormField>
      )}
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      <Button block loading={saving} variant={'primary'} onClick={submit}>
        {t(route ? 'webhook.form.save' : 'webhook.route.form.add')}
      </Button>
    </Flexbox>
  );
};

/** Add a Channel target to a webhook, or edit one. */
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
