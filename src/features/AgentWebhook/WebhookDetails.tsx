'use client';

import type { GenericWebhookTopicMode, InboundWebhookItem } from '@lobechat/types';
import {
  Button,
  confirmModal,
  createModal,
  Flexbox,
  Icon,
  Input,
  type ModalInstance,
  Switch,
  Tabs,
  Tag,
  Text,
  TextArea,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronRightIcon, KeyRoundIcon, SendIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { motionTokens } from '@/styles/motion.stylex';

import AdvancedSettingsSection from './AdvancedSettingsSection';
import CloseOnNavigate from './CloseOnNavigate';
import DeliveryLog from './DeliveryLog';
import FormField from './FormField';
import { openWebhookKeyModal } from './KeyReveal';
import RouteList from './RouteList';
import { branchesOfWebhookItem } from './routeTarget';
import UsageGuide from './UsageGuide';
import type { WebhookTopicOption } from './useWebhookTopics';
import WebhookModelSelect, {
  useWebhookSupportsModelOverride,
  type WebhookModelValue,
} from './WebhookModelSelect';

export type WebhookPanelTab = 'calls' | 'config';

const NARROW = '@container (max-width: 560px)';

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
  endpointCard: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
  },
  endpointRow: {
    paddingBlock: '8px',
    paddingInline: '12px',
  },
  instructions: {
    fontSize: '14px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  mutedIcon: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  reveal: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: '0fr',
    opacity: 0,
    visibility: 'hidden',
    transitionProperty: 'grid-template-rows, opacity, visibility',
    transitionDuration: {
      'default': `${motionTokens.springNoBounceDuration}, 200ms, 200ms`,
      '@media (prefers-reduced-motion: reduce)': '0s',
    },
    transitionTimingFunction: `${motionTokens.springNoBounce}, ease, ease`,
  },
  revealClip: {
    minInlineSize: 0,
    minBlockSize: 0,
    overflow: 'hidden',
  },
  revealOpen: {
    gridTemplateRows: '1fr',
    opacity: 1,
    visibility: 'visible',
  },
  saveBarInner: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginBlockStart: '16px',
    paddingBlock: '12px',
    paddingInline: '24px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgElevated,
  },
  saveBarSticky: {
    position: 'sticky',
    insetBlockEnd: '-16px',
    zIndex: 2,
    marginInline: '-24px',
    pointerEvents: 'none',
  },
  saveBarStickyOpen: {
    pointerEvents: 'auto',
  },
  statusControl: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
  },
  statusDot: {
    flex: 'none',
    inlineSize: '6px',
    blockSize: '6px',
    borderRadius: '9999px',
    backgroundColor: cssVar.colorSuccess,
  },
  statusDotPaused: {
    backgroundColor: cssVar.colorTextQuaternary,
  },
  statusLabel: {
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  statusLabelPaused: {
    color: cssVar.colorTextTertiary,
  },
  taskEditorCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginBlockStart: '12px',
    paddingBlock: '12px',
    paddingInline: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainerSecondary,
  },
  toolbar: {
    paddingBlockEnd: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  unsavedDot: {
    flex: 'none',
    inlineSize: '6px',
    blockSize: '6px',
    borderRadius: '9999px',
    backgroundColor: cssVar.colorWarning,
  },
  unsavedLabel: {
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  usageBody: {
    paddingBlock: '12px',
    paddingInline: '12px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  usageToggle: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    inlineSize: '100%',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: 0,
    borderBlockStartWidth: '1px',
    borderStyle: 'none',
    borderBlockStartStyle: 'solid',
    borderColor: 'currentcolor',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    font: 'inherit',
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    textAlign: 'start',
    backgroundColor: {
      'default': cssVar.colorBgContainerSecondary,
      ':hover': cssVar.colorFillTertiary,
    },
    transitionProperty: 'background-color',
    transitionDuration: '150ms',
  },
  value: {
    flex: '1',
    minInlineSize: 0,
    padding: 0,
    borderWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
});

const Section = ({
  children,
  extra,
  label,
}: {
  children: ReactNode;
  extra?: ReactNode;
  label: string;
}) => (
  <Flexbox gap={8}>
    <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
      <Text weight={600}>{label}</Text>
      {extra}
    </Flexbox>
    {children}
  </Flexbox>
);

const modelValueOf = (source?: { model?: string; provider?: string }): WebhookModelValue | null =>
  source?.model && source?.provider ? { model: source.model, provider: source.provider } : null;

interface WebhookDetailsProps {
  agentId?: string;
  /** Which tab opens first: configuration (default) or recent calls. */
  defaultTab?: WebhookPanelTab;
  item: InboundWebhookItem;
  /** The webhook after any change made here, for the list to patch its row. */
  onChange: (item: InboundWebhookItem) => void;
  testDeliveryId?: string;
}

/**
 * Unified webhook panel combining configuration (ingress URL & key, task instructions, optional
 * LobeHub-harness model override, unified Channel targets, and collapsible execution settings)
 * with the call & delivery log.
 */
const WebhookDetails = ({
  agentId,
  defaultTab = 'config',
  item: initial,
  onChange,
  testDeliveryId: initialTestId,
}: WebhookDetailsProps) => {
  const { t } = useTranslation('agent');
  const channelsEnabled = useChannelsEnabled();
  const [item, setItem] = useState(initial);
  const [activeTab, setActiveTab] = useState<WebhookPanelTab>(
    defaultTab === 'calls' && initial.canManage ? 'calls' : 'config',
  );

  const source = item.source.kind === 'generic' ? item.source : undefined;
  const resolvedAgentId = agentId || item.agent?.id || '';
  const canConfigureGeneric = item.source.kind === 'generic' && item.canConfigure;
  const canAddRoute = channelsEnabled && canConfigureGeneric && !!resolvedAgentId;
  const supportsModelOverride = useWebhookSupportsModelOverride(
    resolvedAgentId,
    item.agent ? Boolean(item.agent.isHeterogeneous) : undefined,
  );

  const [name, setName] = useState(item.name ?? '');
  const [instructions, setInstructions] = useState(item.instructions ?? '');
  const [topicMode, setTopicMode] = useState<GenericWebhookTopicMode>(source?.topicMode ?? 'new');
  const [autoApprove, setAutoApprove] = useState(source?.autoApprove ?? false);
  const [modelOverride, setModelOverride] = useState<WebhookModelValue | null>(() =>
    modelValueOf(source),
  );
  const [topic, setTopic] = useState<WebhookTopicOption | undefined>(
    source?.topicId && item.topic ? item.topic : undefined,
  );
  // Tracks explicit Topic changes so a `reuse` webhook whose pinned Topic was deleted does not open dirty.
  const [topicTouched, setTopicTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<InlineErrorState | null>(null);
  const [switching, setSwitching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testDeliveryId, setTestDeliveryId] = useState(initialTestId);
  const [taskExpanded, setTaskExpanded] = useState(false);
  const [usageExpanded, setUsageExpanded] = useState(() => !item.lastDeliveryAt);
  const branches = branchesOfWebhookItem(item);
  const showGraph = channelsEnabled && !!source && branches.length > 0;
  const showModelField = canConfigureGeneric && supportsModelOverride;

  const currentTopicId = source?.topicMode === 'reuse' ? (source.topicId ?? null) : null;
  const topicChanged =
    topicMode === 'reuse'
      ? topicTouched && (topic?.id ?? null) !== currentTopicId
      : currentTopicId !== null;
  const modelChanged =
    supportsModelOverride &&
    ((modelOverride?.model ?? null) !== (source?.model ?? null) ||
      (modelOverride?.provider ?? null) !== (source?.provider ?? null));
  const isDirty =
    canConfigureGeneric &&
    (name.trim() !== (item.name ?? '') ||
      instructions.trim() !== (item.instructions ?? '') ||
      topicMode !== (source?.topicMode ?? 'new') ||
      topicChanged ||
      autoApprove !== (source?.autoApprove ?? false) ||
      modelChanged);

  const deliversToChannel =
    channelsEnabled &&
    (Boolean(item.hiddenRouteCount) ||
      branches.some(
        (branch) =>
          branch.enabled && (branch.targets.length > 0 || Boolean(branch.hiddenTargetCount)),
      ));

  const handleItemChange = (next: InboundWebhookItem) => {
    setItem(next);
    onChange(next);
  };

  const resetForm = () => {
    const nextSource = item.source.kind === 'generic' ? item.source : undefined;
    setName(item.name ?? '');
    setInstructions(item.instructions ?? '');
    setTopicMode(nextSource?.topicMode ?? 'new');
    setAutoApprove(nextSource?.autoApprove ?? false);
    setModelOverride(modelValueOf(nextSource));
    setTopic(nextSource?.topicId && item.topic ? item.topic : undefined);
    setTopicTouched(false);
    setSaveError(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await inboundWebhookService.update(item.id, {
        autoApprove,
        instructions,
        ...(modelChanged && {
          model: modelOverride?.model ?? null,
          provider: modelOverride?.provider ?? null,
        }),
        name,
        topicId: topicMode === 'reuse' ? (topic?.id ?? null) : null,
        topicMode,
      });
      const updatedSource = updated.source.kind === 'generic' ? updated.source : undefined;
      handleItemChange(updated);
      setName(updated.name ?? '');
      setInstructions(updated.instructions ?? '');
      setModelOverride(modelValueOf(updatedSource));
      setTopicTouched(false);
      toast.success(t('webhook.form.saved'));
    } catch (err) {
      console.error(err);
      setSaveError(toInlineError(t('webhook.form.saveFailed'), err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (nextActive: boolean) => {
    if (switching) return;
    const paused = !nextActive;
    setSwitching(true);
    try {
      handleItemChange(await inboundWebhookService.update(item.id, { paused }));
      toast.success(t(paused ? 'webhook.paused' : 'webhook.resumed'));
    } catch {
      toast.error(t('webhook.updateFailed'));
    } finally {
      setSwitching(false);
    }
  };

  const handleSendTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      const result = await inboundWebhookService.sendTest(item.id);
      if (result.accepted) {
        toast.success(t('webhook.test.sent'));
        setTestDeliveryId(result.deliveryId);
        setActiveTab('calls');
      } else {
        toast.error(t(result.status === 409 ? 'webhook.test.paused' : 'webhook.test.failed'));
      }
    } catch {
      toast.error(t('webhook.test.failed'));
    } finally {
      setTesting(false);
    }
  };

  const handleRotateKey = () => {
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.rotate.content'),
      okButtonProps: { danger: true },
      okText: t('webhook.rotate.ok'),
      onOk: async () => {
        try {
          const rotated = await inboundWebhookService.rotateToken(item.id);
          handleItemChange(rotated.item);
          if (rotated.item.endpoint) {
            openWebhookKeyModal({ endpoint: rotated.item.endpoint, secret: rotated.secret });
          }
        } catch {
          toast.error(t('webhook.updateFailed'));
        }
      },
      title: t('webhook.rotate.title'),
    });
  };

  const isPaused = item.status === 'paused';
  const routes = channelsEnabled && (
    <RouteList
      showEmpty
      agentId={resolvedAgentId}
      canAdd={canAddRoute}
      item={item}
      task={{
        canEdit: canConfigureGeneric,
        expanded: taskExpanded,
        instructions,
        onToggle: () => setTaskExpanded((open) => !open),
      }}
      onChange={handleItemChange}
    />
  );

  return (
    <Flexbox gap={20}>
      <Flexbox
        horizontal
        align={'center'}
        gap={12}
        justify={'space-between'}
        wrap={'wrap'}
        {...stylex.props(styles.toolbar)}
      >
        {item.canManage ? (
          <Tabs
            activeKey={activeTab}
            size={'small'}
            style={{ width: 'auto' }}
            items={[
              { key: 'config', label: t('webhook.panel.tabs.config') },
              { key: 'calls', label: t('webhook.panel.tabs.calls') },
            ]}
            onChange={(key) => setActiveTab(key as WebhookPanelTab)}
          />
        ) : (
          <Text weight={600}>{t('webhook.panel.tabs.config')}</Text>
        )}
        <Flexbox horizontal align={'center'} gap={12}>
          {item.canManage && (
            <div {...stylex.props(styles.statusControl)}>
              <span {...stylex.props(styles.statusDot, isPaused && styles.statusDotPaused)} />
              <span {...stylex.props(styles.statusLabel, isPaused && styles.statusLabelPaused)}>
                {t(isPaused ? 'webhook.panel.statusPaused' : 'webhook.panel.statusActive')}
              </span>
              <Switch
                aria-label={t(isPaused ? 'webhook.actions.resume' : 'webhook.actions.pause')}
                checked={!isPaused}
                loading={switching}
                size={'small'}
                onChange={(checked) => void handleToggleActive(checked)}
              />
            </div>
          )}
          {canConfigureGeneric && activeTab === 'config' && (
            <Button
              disabled={isPaused}
              icon={SendIcon}
              loading={testing}
              size={'small'}
              title={isPaused ? t('webhook.test.paused') : undefined}
              variant={'outline'}
              onClick={() => void handleSendTest()}
            >
              {t('webhook.actions.test')}
            </Button>
          )}
        </Flexbox>
      </Flexbox>

      {activeTab === 'calls' && item.canManage ? (
        <DeliveryLog
          agentId={resolvedAgentId}
          canSendTest={canConfigureGeneric}
          key={testDeliveryId}
          sendingTest={testing}
          testDeliveryId={testDeliveryId}
          testDisabled={isPaused}
          webhook={item}
          onSendTest={handleSendTest}
        />
      ) : (
        <Flexbox>
          <Flexbox gap={24}>
            {item.endpoint && (
              <Section
                label={t('webhook.endpoint.label')}
                extra={
                  canConfigureGeneric && (
                    <Button
                      icon={KeyRoundIcon}
                      size={'small'}
                      variant={'outline'}
                      onClick={handleRotateKey}
                    >
                      {t('webhook.actions.rotate')}
                    </Button>
                  )
                }
              >
                <div {...stylex.props(styles.endpointCard)}>
                  <div {...stylex.props(styles.endpointRow)}>
                    <CopyableLabel
                      wrap
                      className={stylex.props(styles.value).className}
                      value={item.endpoint}
                    />
                  </div>
                  <button
                    aria-expanded={usageExpanded}
                    type={'button'}
                    {...stylex.props(styles.usageToggle)}
                    onClick={() => setUsageExpanded((open) => !open)}
                  >
                    <Icon
                      className={stylex.props(styles.mutedIcon).className}
                      icon={usageExpanded ? ChevronDownIcon : ChevronRightIcon}
                    />
                    <span>{t('webhook.actions.usage')}</span>
                  </button>
                  <div
                    aria-hidden={!usageExpanded}
                    {...stylex.props(styles.reveal, usageExpanded && styles.revealOpen)}
                  >
                    <div {...stylex.props(styles.revealClip)}>
                      <div {...stylex.props(styles.usageBody)}>
                        <UsageGuide endpoint={item.endpoint} />
                      </div>
                    </div>
                  </div>
                </div>
              </Section>
            )}

            {canConfigureGeneric && (
              <Flexbox gap={16}>
                <div {...stylex.props(styles.basicsContainer)}>
                  <div {...stylex.props(showModelField && styles.basicsGrid)}>
                    <FormField label={t('webhook.form.name.label')}>
                      <Input
                        maxLength={100}
                        placeholder={t('webhook.form.name.placeholder')}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </FormField>
                    {showModelField && (
                      <FormField
                        hint={t('webhook.form.model.hint')}
                        label={t('webhook.form.model.label')}
                      >
                        <WebhookModelSelect value={modelOverride} onChange={setModelOverride} />
                      </FormField>
                    )}
                  </div>
                </div>

                {!showGraph && (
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
                )}
              </Flexbox>
            )}

            {!canConfigureGeneric && supportsModelOverride && source?.model && (
              <Section label={t('webhook.form.model.label')}>
                <Flexbox horizontal>
                  <Tag>{source.model}</Tag>
                </Flexbox>
              </Section>
            )}

            {showGraph && (
              <div>
                {routes}
                {canConfigureGeneric ? (
                  <div
                    aria-hidden={!taskExpanded}
                    {...stylex.props(styles.reveal, taskExpanded && styles.revealOpen)}
                  >
                    <div {...stylex.props(styles.revealClip)}>
                      <div {...stylex.props(styles.taskEditorCard)}>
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
                      </div>
                    </div>
                  </div>
                ) : (
                  item.instructions && (
                    <div
                      aria-hidden={!taskExpanded}
                      {...stylex.props(styles.reveal, taskExpanded && styles.revealOpen)}
                    >
                      <div {...stylex.props(styles.revealClip)}>
                        <div {...stylex.props(styles.taskEditorCard)}>
                          <Section label={t('webhook.details.instructions')}>
                            <span {...stylex.props(styles.instructions)}>{item.instructions}</span>
                          </Section>
                        </div>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {!showGraph && !canConfigureGeneric && item.instructions && (
              <Section label={t('webhook.details.instructions')}>
                <span {...stylex.props(styles.instructions)}>{item.instructions}</span>
              </Section>
            )}

            {!showGraph && routes}

            {canConfigureGeneric && (
              <AdvancedSettingsSection
                agentId={resolvedAgentId}
                autoApprove={autoApprove}
                deliversToChannel={deliversToChannel}
                topic={topic}
                topicMode={topicMode}
                onAutoApproveChange={setAutoApprove}
                onTopicModeChange={setTopicMode}
                onTopicChange={(next) => {
                  setTopic(next);
                  setTopicTouched(true);
                }}
              />
            )}
          </Flexbox>

          <div
            aria-hidden={!isDirty && !saveError}
            {...stylex.props(
              styles.reveal,
              styles.saveBarSticky,
              (isDirty || Boolean(saveError)) && styles.revealOpen,
              (isDirty || Boolean(saveError)) && styles.saveBarStickyOpen,
            )}
          >
            <div {...stylex.props(styles.revealClip)}>
              <div {...stylex.props(styles.saveBarInner)}>
                {saveError && (
                  <InlineErrorText detail={saveError.detail}>{saveError.summary}</InlineErrorText>
                )}
                {isDirty && (
                  <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
                    <Flexbox horizontal align={'center'} gap={8}>
                      <span {...stylex.props(styles.unsavedDot)} />
                      <span {...stylex.props(styles.unsavedLabel)}>
                        {t('webhook.form.unsaved')}
                      </span>
                    </Flexbox>
                    <Flexbox horizontal align={'center'} gap={8}>
                      <Button disabled={saving} variant={'ghost'} onClick={resetForm}>
                        {t('webhook.form.reset')}
                      </Button>
                      <Button
                        loading={saving}
                        variant={'primary'}
                        onClick={() => void handleSave()}
                      >
                        {t('webhook.form.save')}
                      </Button>
                    </Flexbox>
                  </Flexbox>
                )}
              </div>
            </div>
          </div>
        </Flexbox>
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
        <WebhookDetails
          agentId={props.agentId}
          defaultTab={props.defaultTab}
          item={props.item}
          testDeliveryId={props.testDeliveryId}
          onChange={props.onChange}
        />
      </CloseOnNavigate>
    ),
    footer: null,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: props.title,
    width: 'min(92vw, 760px)',
  });
