'use client';

import type {
  GenericWebhookTopicMode,
  InboundWebhookDeliverySelection,
  InboundWebhookItem,
  InboundWebhookItemWithSecret,
  InboundWebhookPlanLimit,
  InboundWebhookRouteItem,
} from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  Icon,
  Input,
  type ModalInstance,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as translate } from 'i18next';
import { CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import WebhookPlanUpgrade from '@/business/client/features/WebhookPlanUpgrade';
import AsyncError from '@/components/AsyncError';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { inboundWebhookService } from '@/services/inboundWebhook';

import CloseOnNavigate from './CloseOnNavigate';
import { useWebhookDeliveryTargets, webhookDeliveryTargets } from './deliveryTargets';
import FormField from './FormField';
import { KeyReveal } from './KeyReveal';
import { planLimitTitle, readPlanLimit } from './planLimit';
import RouteList from './RouteList';
import TopicPicker from './TopicPicker';
import type { WebhookTopicOption } from './useWebhookTopics';

const styles = stylex.create({
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  successIcon: { color: cssVar.colorSuccess },
  warning: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorWarning },
});

interface WebhookFormProps {
  agentId: string;
  /** Edit this webhook; absent: create one. */
  item?: InboundWebhookItem;
  /** The plan refused the creation; the page behind can say so too. */
  onRefused?: () => void;
  onSaved: (item: InboundWebhookItem) => void;
}

const WebhookForm = ({ agentId, item: initialItem, onRefused, onSaved }: WebhookFormProps) => {
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  // Kept in sync when Channel routes are added, edited, paused or removed inside this modal.
  const [item, setItem] = useState(initialItem);
  const [draftRoutes, setDraftRoutes] = useState<InboundWebhookRouteItem[]>([]);
  const source = item?.source.kind === 'generic' ? item.source : undefined;
  const [name, setName] = useState(item?.name ?? '');
  const [instructions, setInstructions] = useState(item?.instructions ?? '');
  const [topicMode, setTopicMode] = useState<GenericWebhookTopicMode>(source?.topicMode ?? 'new');
  const [autoApprove, setAutoApprove] = useState(source?.autoApprove ?? false);
  const [delivery, setDelivery] = useState<InboundWebhookDeliverySelection>();
  const { channelsEnabled, targets } = useWebhookDeliveryTargets(agentId);
  const configured = source?.delivery;
  const direct = targets.data?.directChannel;
  const groups = targets.data?.channels ?? [];
  const selected = delivery === undefined ? configured : delivery;
  const channelId = typeof selected === 'object' ? selected?.channelId : undefined;
  const threadId = typeof selected === 'object' ? selected?.threadId : undefined;
  const group = groups.find((channel) => channel.channelId === channelId);
  const routes = item ? (item.routes ?? []) : draftRoutes;
  const hasRoutes = channelsEnabled && routes.some((route) => route.enabled);
  const canManageRoutes =
    channelsEnabled && (item ? item.source.kind === 'generic' && item.canConfigure : true);
  const keepCurrent =
    !!configured &&
    !(direct?.channelId === configured.channelId && !configured.threadId) &&
    !groups.some(
      (channel) =>
        channel.channelId === configured.channelId &&
        (!configured.threadId ||
          channel.threads.some((thread) => thread.threadId === configured.threadId)),
    );
  const channelValue =
    selected === 'direct' || (direct?.channelId && channelId === direct.channelId && !threadId)
      ? 'direct'
      : group && (!threadId || group.threads.some((thread) => thread.threadId === threadId))
        ? group.channelId
        : selected
          ? 'keep'
          : !item && delivery === undefined && direct
            ? 'direct'
            : 'topic';
  const deliversToChannel = channelsEnabled && (hasRoutes || channelValue !== 'topic');
  // The topic a `reuse` webhook continues; the row carries it as `topic` when one was picked.
  const [topic, setTopic] = useState<WebhookTopicOption | undefined>(
    source?.topicId && item?.topic ? item.topic : undefined,
  );
  const [saving, setSaving] = useState(false);
  /** Save/create failure, shown above the submit button: the modal stays open with the user's input. */
  const [error, setError] = useState<InlineErrorState | null>(null);
  const [planLimit, setPlanLimit] = useState<InboundWebhookPlanLimit>();
  // Set once a new webhook exists; the modal then shows its URL and its key, this one time.
  const [created, setCreated] = useState<InboundWebhookItemWithSecret>();

  const handlePersistedRouteChange = (next: InboundWebhookItem) => {
    setItem(next);
    onSaved(next);
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    setPlanLimit(undefined);
    try {
      const settings = {
        autoApprove,
        delivery,
        instructions,
        name,
        topicId: topicMode === 'reuse' ? (topic?.id ?? null) : null,
        topicMode,
      };
      if (item) {
        onSaved(await inboundWebhookService.update(item.id, settings));
        toast.success(t('webhook.form.saved'));
        close();
      } else {
        const next = await inboundWebhookService.create(agentId, settings);
        let latestItem = next.item;
        let routeFailed = false;
        for (const draft of draftRoutes) {
          try {
            const result = await inboundWebhookService.upsertRoute(latestItem.id, {
              channelId: draft.channelId,
              enabled: draft.enabled,
              instructions: draft.instructions,
              ...(draft.threadId && { threadId: draft.threadId }),
            });
            latestItem = result.item;
          } catch (routeErr) {
            console.error(routeErr);
            routeFailed = true;
          }
        }
        if (routeFailed) toast.error(t('webhook.route.form.saveFailed'));
        onSaved(latestItem);
        setCreated({ ...next, item: latestItem });
      }
    } catch (err) {
      console.error(err);
      const refusedBy = readPlanLimit(err);
      if (refusedBy) {
        setPlanLimit(refusedBy);
        onRefused?.();
      } else
        setError(
          toInlineError(t(item ? 'webhook.form.saveFailed' : 'webhook.form.createFailed'), err),
        );
    } finally {
      setSaving(false);
    }
  };

  if (created?.item.endpoint) {
    return (
      <Flexbox gap={16}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Icon className={stylex.props(styles.successIcon).className} icon={CheckCircle2} />
          <Text weight={500}>{t('webhook.created.title')}</Text>
        </Flexbox>
        <KeyReveal endpoint={created.item.endpoint} secret={created.secret} />
        <Button block variant={'primary'} onClick={() => close()}>
          {t('webhook.created.done')}
        </Button>
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={20}>
      <FormField label={t('webhook.form.name.label')}>
        <Input
          maxLength={100}
          placeholder={t('webhook.form.name.placeholder')}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </FormField>
      <FormField
        hint={t('webhook.form.instructions.hint')}
        label={t('webhook.form.instructions.label')}
      >
        <TextArea
          autoSize={{ maxRows: 8, minRows: 3 }}
          maxLength={4000}
          placeholder={t('webhook.form.instructions.placeholder')}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </FormField>
      <FormField
        label={t('webhook.form.topicMode.label')}
        hint={t(
          topicMode === 'reuse'
            ? 'webhook.form.topicMode.reuseHint'
            : 'webhook.form.topicMode.newHint',
        )}
      >
        <Segmented
          block
          value={topicMode}
          options={[
            { label: t('webhook.topicMode.new'), value: 'new' },
            { label: t('webhook.topicMode.reuse'), value: 'reuse' },
          ]}
          onChange={(value) => setTopicMode(value as GenericWebhookTopicMode)}
        />
      </FormField>
      {topicMode === 'reuse' && (
        <FormField hint={t('webhook.topic.hint')} label={t('webhook.topic.label')}>
          <TopicPicker agentId={agentId} value={topic} onChange={setTopic} />
        </FormField>
      )}
      {channelsEnabled &&
        !targets.data &&
        (targets.error ? (
          <Flexbox gap={8}>
            <AsyncError
              error={targets.error}
              variant={'inline'}
              onRetry={() => {
                void webhookDeliveryTargets.revalidate(agentId);
              }}
            />
            {!item && (
              <Button
                disabled={delivery === null}
                size={'small'}
                variant={'ghost'}
                onClick={() => setDelivery(null)}
              >
                {t('webhook.delivery.topic')}
              </Button>
            )}
          </Flexbox>
        ) : (
          <Skeleton height={32} width={'100%'} />
        ))}
      {channelsEnabled && targets.data?.available && (
        <FormField
          hint={hasRoutes ? t('webhook.delivery.routesTakeOver') : undefined}
          label={t('webhook.delivery.label')}
        >
          <Select
            aria-label={t('webhook.delivery.label')}
            value={channelValue}
            options={[
              ...(direct ? [{ label: t('webhook.delivery.direct'), value: 'direct' }] : []),
              ...(keepCurrent ? [{ label: t('webhook.delivery.keep'), value: 'keep' }] : []),
              ...groups.map((channel) => ({ label: channel.title, value: channel.channelId })),
              { label: t('webhook.delivery.topic'), value: 'topic' },
            ]}
            onChange={(value) => {
              if (!value || value === channelValue) return;
              if (value === 'keep') setDelivery(undefined);
              else if (value === 'topic') setDelivery(null);
              else if (value === 'direct') setDelivery('direct');
              else setDelivery({ channelId: value });
            }}
          />
          {group && channelValue === group.channelId && group.threads.length > 0 && (
            <Select
              aria-label={t('webhook.delivery.thread')}
              value={threadId ?? 'timeline'}
              options={[
                { label: t('webhook.delivery.timeline'), value: 'timeline' },
                ...group.threads.map((thread) => ({
                  label: thread.title?.trim() || t('webhook.delivery.untitledThread'),
                  value: thread.threadId,
                })),
              ]}
              onChange={(value) => {
                if (value)
                  setDelivery({
                    channelId: group.channelId,
                    ...(value !== 'timeline' && { threadId: value }),
                  });
              }}
            />
          )}
        </FormField>
      )}
      {channelsEnabled && (targets.data?.available || routes.length > 0) && (
        <CloseOnNavigate>
          {item ? (
            <RouteList
              showEmpty
              agentId={agentId}
              canAdd={canManageRoutes}
              item={item}
              onChange={handlePersistedRouteChange}
            />
          ) : (
            <RouteList
              showEmpty
              agentId={agentId}
              canAdd={canManageRoutes}
              draftRoutes={draftRoutes}
              onDraftChange={setDraftRoutes}
            />
          )}
        </CloseOnNavigate>
      )}
      <Flexbox gap={6}>
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
          <Text weight={500}>{t('webhook.form.autoApprove.label')}</Text>
          <Switch checked={autoApprove} onChange={setAutoApprove} />
        </Flexbox>
        <span {...stylex.props(autoApprove ? styles.warning : styles.hint)}>
          {autoApprove
            ? t(
                deliversToChannel
                  ? 'webhook.delivery.autoApproveOn'
                  : 'webhook.form.autoApprove.onHint',
              )
            : t(
                deliversToChannel
                  ? 'webhook.delivery.autoApproveOff'
                  : 'webhook.form.autoApprove.offHint',
              )}
        </span>
      </Flexbox>
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      {planLimit && (
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
          <InlineErrorText>{planLimitTitle(t, planLimit)}</InlineErrorText>
          <WebhookPlanUpgrade code={planLimit.code} />
        </Flexbox>
      )}
      <Button
        block
        disabled={channelsEnabled && !item && !targets.data && delivery !== null}
        loading={saving}
        variant={'primary'}
        onClick={submit}
      >
        {t(item ? 'webhook.form.save' : 'webhook.form.create')}
      </Button>
    </Flexbox>
  );
};

/** Create a webhook for the agent, or edit one; `onSaved` gets the resulting row. */
export const openWebhookFormModal = (props: WebhookFormProps): ModalInstance =>
  createModal({
    content: <WebhookForm {...props} />,
    footer: null,
    // After creating, the modal holds the key, shown once: only its button closes it then.
    maskClosable: !!props.item,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate(props.item ? 'webhook.form.editTitle' : 'webhook.form.createTitle', {
      ns: 'agent',
    }),
    width: 'min(90vw, 520px)',
  });
