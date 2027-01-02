'use client';

import type {
  GenericWebhookTopicMode,
  InboundWebhookBranchItem,
  InboundWebhookItem,
  InboundWebhookItemWithSecret,
  InboundWebhookPlanLimit,
} from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  Icon,
  Input,
  type ModalInstance,
  Skeleton,
  Text,
  TextArea,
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

import AdvancedSettingsSection from './AdvancedSettingsSection';
import CloseOnNavigate from './CloseOnNavigate';
import { useWebhookDeliveryTargets, webhookDeliveryTargets } from './deliveryTargets';
import FormField from './FormField';
import { KeyReveal } from './KeyReveal';
import { planLimitTitle, readPlanLimit } from './planLimit';
import RouteList from './RouteList';
import { defaultDraftBranches } from './routeTarget';
import type { WebhookTopicOption } from './useWebhookTopics';
import WebhookModelSelect, {
  useWebhookSupportsModelOverride,
  type WebhookModelValue,
} from './WebhookModelSelect';

const NARROW = '@container (max-width: 520px)';

const styles = stylex.create({
  basicsContainer: {
    containerType: 'inline-size',
  },
  basicsGrid: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      [NARROW]: 'minmax(0, 1fr)',
    },
    alignItems: 'start',
    gap: '16px',
  },
  successIcon: { color: cssVar.colorSuccess },
});

interface WebhookFormProps {
  agentId: string;
  /** The plan refused the creation; the page behind can say so too. */
  onRefused?: () => void;
  onSaved: (item: InboundWebhookItem) => void;
}

const WebhookForm = ({ agentId, onRefused, onSaved }: WebhookFormProps) => {
  const { t } = useTranslation('agent');
  const { close } = useModalContext();
  // `null` before the user modifies the draft list: resolves to the default direct Channel once targets load.
  const [editedDraftBranches, setEditedDraftBranches] = useState<InboundWebhookBranchItem[] | null>(
    null,
  );
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [modelOverride, setModelOverride] = useState<WebhookModelValue | null>(null);
  const [topicMode, setTopicMode] = useState<GenericWebhookTopicMode>('new');
  const [autoApprove, setAutoApprove] = useState(false);
  const supportsModelOverride = useWebhookSupportsModelOverride(agentId);
  const { channelsEnabled, targets } = useWebhookDeliveryTargets(agentId);

  const draftBranches = editedDraftBranches ?? defaultDraftBranches(targets.data);
  const deliversToChannel =
    channelsEnabled && draftBranches.some((branch) => branch.enabled && branch.targets.length > 0);

  const [topic, setTopic] = useState<WebhookTopicOption | undefined>();
  const [saving, setSaving] = useState(false);
  /** Create failure, shown above the submit button: the modal stays open with the user's input. */
  const [error, setError] = useState<InlineErrorState | null>(null);
  const [planLimit, setPlanLimit] = useState<InboundWebhookPlanLimit>();
  // Set once the new webhook exists; the modal then shows its URL and its key, this one time.
  const [created, setCreated] = useState<InboundWebhookItemWithSecret>();

  const submit = async () => {
    setSaving(true);
    setError(null);
    setPlanLimit(undefined);
    try {
      const initialBranches = channelsEnabled
        ? draftBranches.map((draft) => ({
            ...(!draft.fallback && draft.condition.trim()
              ? { condition: draft.condition.trim() }
              : {}),
            enabled: draft.enabled,
            ...(draft.fallback ? { fallback: true } : {}),
            targets: draft.targets.map((target) => ({
              channelId: target.channelId,
              ...(target.enabled === false ? { enabled: false } : {}),
              ...(target.instructions.trim() ? { instructions: target.instructions.trim() } : {}),
              ...(target.threadId ? { threadId: target.threadId } : {}),
            })),
          }))
        : undefined;
      const next = await inboundWebhookService.create(agentId, {
        autoApprove,
        ...(initialBranches !== undefined && { branches: initialBranches }),
        instructions,
        ...(supportsModelOverride && modelOverride
          ? { model: modelOverride.model, provider: modelOverride.provider }
          : {}),
        name,
        topicId: topicMode === 'reuse' ? (topic?.id ?? null) : null,
        topicMode,
      });
      onSaved(next.item);
      setCreated(next);
    } catch (err) {
      console.error(err);
      const refusedBy = readPlanLimit(err);
      if (refusedBy) {
        setPlanLimit(refusedBy);
        onRefused?.();
      } else setError(toInlineError(t('webhook.form.createFailed'), err));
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

  const waitingTargets = channelsEnabled && !targets.data && editedDraftBranches === null;
  const topicOnlySelected = editedDraftBranches !== null && editedDraftBranches.length === 0;

  return (
    <Flexbox gap={20}>
      <div {...stylex.props(styles.basicsContainer)}>
        <div {...stylex.props(supportsModelOverride && styles.basicsGrid)}>
          <FormField label={t('webhook.form.name.label')}>
            <Input
              maxLength={100}
              placeholder={t('webhook.form.name.placeholder')}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </FormField>
          {supportsModelOverride && (
            <FormField hint={t('webhook.form.model.hint')} label={t('webhook.form.model.label')}>
              <WebhookModelSelect value={modelOverride} onChange={setModelOverride} />
            </FormField>
          )}
        </div>
      </div>
      <FormField
        hint={t('webhook.form.instructions.unifiedHint')}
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
            <Button
              disabled={topicOnlySelected}
              size={'small'}
              title={topicOnlySelected ? t('webhook.delivery.topic') : undefined}
              variant={'outline'}
              onClick={() => setEditedDraftBranches([])}
            >
              {t('webhook.delivery.topic')}
            </Button>
          </Flexbox>
        ) : (
          <Skeleton height={48} width={'100%'} />
        ))}
      {channelsEnabled && (targets.data?.available || draftBranches.length > 0) && (
        <CloseOnNavigate>
          <RouteList
            canAdd
            showEmpty
            agentId={agentId}
            draftBranches={draftBranches}
            onDraftChange={setEditedDraftBranches}
          />
        </CloseOnNavigate>
      )}
      <AdvancedSettingsSection
        agentId={agentId}
        autoApprove={autoApprove}
        deliversToChannel={deliversToChannel}
        topic={topic}
        topicMode={topicMode}
        onAutoApproveChange={setAutoApprove}
        onTopicChange={setTopic}
        onTopicModeChange={setTopicMode}
      />
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
      {planLimit && (
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
          <InlineErrorText>{planLimitTitle(t, planLimit)}</InlineErrorText>
          <WebhookPlanUpgrade code={planLimit.code} />
        </Flexbox>
      )}
      <Button
        block
        disabled={waitingTargets}
        loading={saving}
        title={waitingTargets ? t('webhook.form.loadingTargets') : undefined}
        variant={'primary'}
        onClick={submit}
      >
        {t('webhook.form.create')}
      </Button>
    </Flexbox>
  );
};

/** Create a webhook for the agent; `onSaved` gets the resulting row. */
export const openWebhookFormModal = (props: WebhookFormProps): ModalInstance =>
  createModal({
    content: <WebhookForm {...props} />,
    footer: null,
    // After creating, the modal holds the key, shown once: only its button closes it then.
    maskClosable: false,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate('webhook.form.createTitle', { ns: 'agent' }),
    width: 'min(90vw, 560px)',
  });
