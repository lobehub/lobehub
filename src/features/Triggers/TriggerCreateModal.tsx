'use client';

import type {
  GenericWebhookTopicMode,
  InboundWebhookItem,
  InboundWebhookItemWithSecret,
} from '@lobechat/types';
import {
  Button,
  Center,
  createModal,
  Flexbox,
  Icon,
  Input,
  type ModalInstance,
  Segmented,
  Select,
  Switch,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t as translate } from 'i18next';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BellRingIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileSpreadsheetIcon,
  MessageSquareIcon,
  SendIcon,
  SparklesIcon,
  WebhookIcon,
  WorkflowIcon,
  ZapIcon,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import TopicPicker from '@/features/AgentWebhook/TopicPicker';
import type { WebhookTopicOption } from '@/features/AgentWebhook/useWebhookTopics';
import { useFetchAgentList } from '@/hooks/useFetchAgentList';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/slices/agentList/selectors';

import { TriggerKeyPanel } from './TriggerKeyPanel';

const styles = stylex.create({
  advancedBox: {
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  advancedToggle: {
    appearance: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    inlineSize: '100%',
    paddingBlock: 0,
    paddingInline: 0,
    borderWidth: 0,
    borderStyle: 'none',
    font: 'inherit',
    fontSize: '13px',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  exampleQuote: {
    appearance: 'none',
    display: 'block',
    inlineSize: '100%',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorPrimaryBorder },
    borderRadius: cssVar.borderRadius,
    font: 'inherit',
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: { 'default': cssVar.colorFillQuaternary, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
  exampleQuoteActive: {
    borderColor: cssVar.colorPrimary,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorPrimaryBg,
  },
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  iconTile: {
    flex: 'none',
    inlineSize: '36px',
    blockSize: '36px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  presetCard: {
    appearance: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorPrimaryBorder },
    borderRadius: cssVar.borderRadius,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: 'none',
  },
  presetGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '8px',
  },
  sourceCard: {
    appearance: 'none',
    display: 'flex',
    alignItems: 'flex-start',
    gap: '12px',
    inlineSize: '100%',
    paddingBlock: '12px',
    paddingInline: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorPrimaryBorder },
    borderRadius: cssVar.borderRadiusLG,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: 'none',
  },
  successIcon: { color: cssVar.colorSuccess },
  warning: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorWarning },
});

const Field = ({
  children,
  hint,
  label,
}: {
  children: ReactNode;
  hint?: ReactNode;
  label: string;
}) => (
  <Flexbox gap={6}>
    <Text weight={500}>{label}</Text>
    {children}
    {hint && <span {...stylex.props(styles.hint)}>{hint}</span>}
  </Flexbox>
);

type Step = 'appEvent' | 'choose' | 'connect' | 'webhook';

interface WebhookPreset {
  descKey: string;
  icon: typeof WebhookIcon;
  id: 'alert' | 'blank' | 'form' | 'nocode';
  instructionsKey?: string;
  nameKey?: string;
  titleKey: string;
}

const WEBHOOK_PRESETS: WebhookPreset[] = [
  {
    descKey: 'triggers.create.presets.form.desc',
    icon: FileSpreadsheetIcon,
    id: 'form',
    instructionsKey: 'triggers.create.presets.form.instructions',
    nameKey: 'triggers.create.presets.form.name',
    titleKey: 'triggers.create.presets.form.title',
  },
  {
    descKey: 'triggers.create.presets.alert.desc',
    icon: BellRingIcon,
    id: 'alert',
    instructionsKey: 'triggers.create.presets.alert.instructions',
    nameKey: 'triggers.create.presets.alert.name',
    titleKey: 'triggers.create.presets.alert.title',
  },
  {
    descKey: 'triggers.create.presets.nocode.desc',
    icon: WorkflowIcon,
    id: 'nocode',
    instructionsKey: 'triggers.create.presets.nocode.instructions',
    nameKey: 'triggers.create.presets.nocode.name',
    titleKey: 'triggers.create.presets.nocode.title',
  },
  {
    descKey: 'triggers.create.presets.blank.desc',
    icon: SparklesIcon,
    id: 'blank',
    titleKey: 'triggers.create.presets.blank.title',
  },
];

export interface TriggerCreateModalProps {
  /** Pre-selected agent (on Agent Profile → Triggers); absent on Global Settings → Triggers. */
  agentId?: string;
  onCreated: (item: InboundWebhookItem) => void;
  /** Navigate to the chosen agent's chat with a prefilled prompt for App Event subscription. */
  onOpenAgentChat?: (agentId: string, prompt: string) => void;
  /** Open the newly created trigger's Activity tab immediately after sending a test. */
  onTestSent?: (item: InboundWebhookItem) => void;
}

const TriggerCreateFlow = ({
  agentId: fixedAgentId,
  onCreated,
  onOpenAgentChat,
  onTestSent,
}: TriggerCreateModalProps) => {
  const { t } = useTranslation(['setting', 'agent', 'chat']);
  const { close } = useModalContext();
  useFetchAgentList();
  const agents = useHomeStore(homeAgentListSelectors.allAgents);

  const selectableAgents = useMemo(
    () => agents.filter((agent) => agent.type === 'agent'),
    [agents],
  );

  const [selectedAgentId, setSelectedAgentId] = useState<string | undefined>(fixedAgentId);
  const effectiveAgentId = fixedAgentId ?? selectedAgentId;

  const [step, setStep] = useState<Step>('choose');
  const [appEventPrompt, setAppEventPrompt] = useState(() =>
    t('triggers.create.appEvent.defaultPrompt'),
  );
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [topicMode, setTopicMode] = useState<GenericWebhookTopicMode>('new');
  const [topic, setTopic] = useState<WebhookTopicOption>();
  const [autoApprove, setAutoApprove] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<InlineErrorState | null>(null);
  const [created, setCreated] = useState<InboundWebhookItemWithSecret>();

  const agentSelectOptions = useMemo(
    () =>
      selectableAgents.map((agent) => {
        const label = agent.title?.trim() || t('untitledAgent', { ns: 'chat' });
        return {
          label: (
            <Flexbox horizontal align={'center'} gap={8}>
              <AgentAvatar
                agentId={agent.id}
                avatar={typeof agent.avatar === 'string' ? agent.avatar : undefined}
                background={agent.backgroundColor ?? undefined}
                name={label}
                size={18}
              />
              <Text ellipsis>{label}</Text>
            </Flexbox>
          ),
          value: agent.id,
        };
      }),
    [selectableAgents, t],
  );

  const applyPreset = (preset: WebhookPreset) => {
    setName(preset.nameKey ? t(preset.nameKey as any) : '');
    setInstructions(preset.instructionsKey ? t(preset.instructionsKey as any) : '');
    setStep('webhook');
  };

  const submit = async () => {
    if (!effectiveAgentId) {
      setError({ summary: t('triggers.create.agentRequired') });
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await inboundWebhookService.create(effectiveAgentId, {
        autoApprove,
        instructions,
        name,
        topicId: topicMode === 'reuse' ? (topic?.id ?? null) : null,
        topicMode,
      });
      onCreated(next.item);
      setCreated(next);
      setStep('connect');
    } catch (err) {
      console.error(err);
      setError(toInlineError(t('webhook.form.createFailed', { ns: 'agent' }), err));
    } finally {
      setSaving(false);
    }
  };

  const sendTestNow = async () => {
    if (!created) return;
    setTesting(true);
    try {
      const result = await inboundWebhookService.sendTest(created.item.id);
      if (result.accepted) {
        toast.success(t('triggers.create.connectStep.testSent'));
        onTestSent?.(created.item);
        close();
      } else {
        toast.error(t('webhook.test.failed', { ns: 'agent' }));
      }
    } catch {
      toast.error(t('webhook.test.failed', { ns: 'agent' }));
    } finally {
      setTesting(false);
    }
  };

  if (step === 'connect' && created?.item.endpoint) {
    return (
      <Flexbox gap={16}>
        <Flexbox gap={4}>
          <Flexbox horizontal align={'center'} gap={8}>
            <Icon
              className={stylex.props(styles.successIcon).className}
              icon={CheckCircle2Icon}
              size={18}
            />
            <Text weight={500}>{t('triggers.create.connectStep.title')}</Text>
          </Flexbox>
          <span {...stylex.props(styles.hint)}>{t('triggers.create.connectStep.desc')}</span>
        </Flexbox>

        <TriggerKeyPanel endpoint={created.item.endpoint} secret={created.secret} />

        <Flexbox horizontal gap={8}>
          <Button
            block
            icon={SendIcon}
            loading={testing}
            variant={'outline'}
            onClick={() => void sendTestNow()}
          >
            {t('triggers.create.connectStep.testNow')}
          </Button>
          <Button block variant={'primary'} onClick={() => close()}>
            {t('webhook.created.done', { ns: 'agent' })}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  if (step === 'appEvent') {
    const examples = [
      t('triggers.create.appEvent.example1'),
      t('triggers.create.appEvent.example2'),
      t('triggers.create.appEvent.example3'),
    ];

    return (
      <Flexbox gap={16}>
        <Button
          icon={ArrowLeftIcon}
          size={'small'}
          style={{ alignSelf: 'flex-start' }}
          variant={'text'}
          onClick={() => setStep('choose')}
        >
          {t('triggers.create.back')}
        </Button>

        {!fixedAgentId && (
          <Field label={t('triggers.create.agentLabel')}>
            <Select
              options={agentSelectOptions}
              placeholder={t('triggers.create.agentPlaceholder')}
              value={selectedAgentId}
              onChange={(value) => setSelectedAgentId(value as string)}
            />
          </Field>
        )}

        <Flexbox gap={8}>
          <Text weight={500}>{t('triggers.create.appEvent.examplesTitle')}</Text>
          {examples.map((example, index) => {
            const active = appEventPrompt.trim() === example.trim();
            return (
              <button
                key={index}
                type={'button'}
                {...stylex.props(styles.exampleQuote, active && styles.exampleQuoteActive)}
                onClick={() => setAppEventPrompt(example)}
              >
                “{example}”
              </button>
            );
          })}
        </Flexbox>

        <Field label={t('triggers.create.appEvent.promptLabel')}>
          <TextArea
            autoSize={{ maxRows: 6, minRows: 3 }}
            value={appEventPrompt}
            onChange={(event) => setAppEventPrompt(event.target.value)}
          />
        </Field>

        <Button
          block
          disabled={!effectiveAgentId}
          icon={MessageSquareIcon}
          variant={'primary'}
          onClick={() => {
            if (!effectiveAgentId) return;
            const finalPrompt =
              appEventPrompt.trim() || t('triggers.create.appEvent.defaultPrompt');
            close();
            onOpenAgentChat?.(effectiveAgentId, finalPrompt);
          }}
        >
          {t('triggers.create.appEvent.action')}
        </Button>
      </Flexbox>
    );
  }

  if (step === 'choose') {
    return (
      <Flexbox gap={16}>
        {!fixedAgentId && (
          <Field label={t('triggers.create.agentLabel')}>
            <Select
              options={agentSelectOptions}
              placeholder={t('triggers.create.agentPlaceholder')}
              value={selectedAgentId}
              onChange={(value) => setSelectedAgentId(value as string)}
            />
          </Field>
        )}

        <Flexbox gap={10}>
          <Text type={'secondary'}>{t('triggers.create.chooseSource')}</Text>

          <button
            type={'button'}
            {...stylex.props(styles.sourceCard)}
            onClick={() => setStep('webhook')}
          >
            <Center {...stylex.props(styles.iconTile)}>
              <Icon icon={WebhookIcon} size={18} />
            </Center>
            <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
              <Text weight={500}>{t('triggers.create.webhook.title')}</Text>
              <span {...stylex.props(styles.hint)}>{t('triggers.create.webhook.desc')}</span>
            </Flexbox>
            <Icon icon={ArrowRightIcon} size={16} style={{ alignSelf: 'center', opacity: 0.5 }} />
          </button>

          <button
            type={'button'}
            {...stylex.props(styles.sourceCard)}
            onClick={() => setStep('appEvent')}
          >
            <Center {...stylex.props(styles.iconTile)}>
              <Icon icon={ZapIcon} size={18} />
            </Center>
            <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
              <Text weight={500}>{t('triggers.create.appEvent.title')}</Text>
              <span {...stylex.props(styles.hint)}>{t('triggers.create.appEvent.desc')}</span>
            </Flexbox>
            <Icon icon={ArrowRightIcon} size={16} style={{ alignSelf: 'center', opacity: 0.5 }} />
          </button>
        </Flexbox>

        <Flexbox gap={8}>
          <Text style={{ fontSize: 12 }} type={'secondary'} weight={500}>
            {t('triggers.create.presetsTitle')}
          </Text>
          <div {...stylex.props(styles.presetGrid)}>
            {WEBHOOK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type={'button'}
                {...stylex.props(styles.presetCard)}
                onClick={() => applyPreset(preset)}
              >
                <Flexbox horizontal align={'center'} gap={6}>
                  <Icon icon={preset.icon} size={14} />
                  <Text style={{ fontSize: 13 }} weight={500}>
                    {t(preset.titleKey as any)}
                  </Text>
                </Flexbox>
                <span {...stylex.props(styles.hint)}>{t(preset.descKey as any)}</span>
              </button>
            ))}
          </div>
        </Flexbox>
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={18}>
      <Button
        icon={ArrowLeftIcon}
        size={'small'}
        style={{ alignSelf: 'flex-start' }}
        variant={'text'}
        onClick={() => setStep('choose')}
      >
        {t('triggers.create.back')}
      </Button>

      {!fixedAgentId && (
        <Field label={t('triggers.create.agentLabel')}>
          <Select
            options={agentSelectOptions}
            placeholder={t('triggers.create.agentPlaceholder')}
            value={selectedAgentId}
            onChange={(value) => {
              setSelectedAgentId(value as string);
              setTopic(undefined);
            }}
          />
        </Field>
      )}

      <Field label={t('webhook.form.name.label', { ns: 'agent' })}>
        <Input
          maxLength={100}
          placeholder={t('webhook.form.name.placeholder', { ns: 'agent' })}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>

      <Field
        hint={t('webhook.form.instructions.hint', { ns: 'agent' })}
        label={t('webhook.form.instructions.label', { ns: 'agent' })}
      >
        <TextArea
          autoSize={{ maxRows: 8, minRows: 3 }}
          maxLength={4000}
          placeholder={t('webhook.form.instructions.placeholder', { ns: 'agent' })}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </Field>

      <Field
        label={t('triggers.drawer.output')}
        hint={t(
          topicMode === 'reuse'
            ? 'webhook.form.topicMode.reuseHint'
            : 'webhook.form.topicMode.newHint',
          { ns: 'agent' },
        )}
      >
        <Segmented
          block
          value={topicMode}
          options={[
            { label: t('webhook.topicMode.new', { ns: 'agent' }), value: 'new' },
            { label: t('webhook.topicMode.reuse', { ns: 'agent' }), value: 'reuse' },
          ]}
          onChange={(value) => setTopicMode(value as GenericWebhookTopicMode)}
        />
      </Field>

      {topicMode === 'reuse' && effectiveAgentId && (
        <Field
          hint={t('webhook.topic.hint', { ns: 'agent' })}
          label={t('webhook.topic.label', { ns: 'agent' })}
        >
          <TopicPicker agentId={effectiveAgentId} value={topic} onChange={setTopic} />
        </Field>
      )}

      <Flexbox gap={10} {...stylex.props(styles.advancedBox)}>
        <button
          aria-expanded={showAdvanced}
          type={'button'}
          {...stylex.props(styles.advancedToggle)}
          onClick={() => setShowAdvanced((open) => !open)}
        >
          <Icon icon={showAdvanced ? ChevronDownIcon : ChevronRightIcon} size={14} />
          <span>{t('triggers.drawer.advanced')}</span>
        </button>
        {showAdvanced && (
          <Flexbox gap={6}>
            <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
              <Text weight={500}>{t('webhook.form.autoApprove.label', { ns: 'agent' })}</Text>
              <Switch checked={autoApprove} onChange={setAutoApprove} />
            </Flexbox>
            <span {...stylex.props(autoApprove ? styles.warning : styles.hint)}>
              {t(
                autoApprove
                  ? 'webhook.form.autoApprove.onHint'
                  : 'webhook.form.autoApprove.offHint',
                { ns: 'agent' },
              )}
            </span>
          </Flexbox>
        )}
      </Flexbox>

      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}

      <Button
        block
        disabled={!effectiveAgentId}
        loading={saving}
        variant={'primary'}
        onClick={submit}
      >
        {t('webhook.form.create', { ns: 'agent' })}
      </Button>
    </Flexbox>
  );
};

/** Open the unified 2-step New Trigger modal (Custom Webhook presets + App Event chat handoff). */
export const openTriggerCreateModal = (props: TriggerCreateModalProps): ModalInstance =>
  createModal({
    content: <TriggerCreateFlow {...props} />,
    footer: null,
    maskClosable: false,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate('triggers.create.title', { ns: 'setting' }),
    width: 'min(92vw, 560px)',
  });
