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
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as translate } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { inboundWebhookService } from '@/services/inboundWebhook';

import ChannelPicker, { type RouteChannelOption } from './ChannelPicker';
import FormField from './FormField';
import { takenRouteChannels } from './routeTarget';

const styles = stylex.create({
  warning: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorWarning },
});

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
  const [channel, setChannel] = useState<RouteChannelOption | undefined>(
    route ? { id: route.channelId, title: route.channelTitle } : undefined,
  );
  const [instructions, setInstructions] = useState(route?.instructions ?? '');
  const [saving, setSaving] = useState(false);
  // Missing answers are named when the form is submitted, not while it is still being filled in.
  const [submitted, setSubmitted] = useState(false);
  /** Save failure, shown above the submit button: the modal stays open with what was typed. */
  const [error, setError] = useState<InlineErrorState | null>(null);

  const autoApprove = item.source.kind === 'generic' && item.source.autoApprove;
  // A paused route posts nothing, so it does not need the webhook to auto-approve.
  const enabled = route?.enabled ?? true;
  const turnsOnAutoApprove = enabled && !autoApprove;
  // A route set to a Thread (from the CLI or by the agent) keeps it while its Channel stays.
  const threadId = route?.threadId && channel?.id === route.channelId ? route.threadId : undefined;
  const missingChannel = submitted && !channel;
  const missingInstructions = submitted && !instructions.trim();

  const submit = async () => {
    setSubmitted(true);
    if (!channel || !instructions.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await inboundWebhookService.upsertRoute(
        item.id,
        {
          channelId: channel.id,
          enabled,
          instructions: instructions.trim(),
          ...(route && { id: route.id }),
          ...(threadId && { threadId }),
        },
        turnsOnAutoApprove ? true : undefined,
      );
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
          threadId
            ? t('webhook.route.form.thread.hint', {
                thread: route?.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
              })
            : t('webhook.route.form.channel.hint')
        }
      >
        <ChannelPicker
          agentId={agentId}
          invalid={missingChannel}
          taken={takenRouteChannels(item, route)}
          value={channel}
          onChange={setChannel}
        />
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
      {turnsOnAutoApprove && (
        <span {...stylex.props(styles.warning)}>{t('webhook.route.form.autoApproveNotice')}</span>
      )}
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      <Button block loading={saving} variant={'primary'} onClick={submit}>
        {t(
          route
            ? 'webhook.form.save'
            : turnsOnAutoApprove
              ? 'webhook.route.form.addWithAutoApprove'
              : 'webhook.route.form.add',
        )}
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
