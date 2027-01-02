'use client';

import type { GenericWebhookTopicMode, InboundWebhookItem } from '@lobechat/types';
import {
  Accordion,
  Button,
  confirmModal,
  createModal,
  Flexbox,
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
import { KeyRoundIcon, SendIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { densityTokens } from '@/styles/density.stylex';

import AdvancedSettingsSection from './AdvancedSettingsSection';
import CloseOnNavigate from './CloseOnNavigate';
import DeliveryLog from './DeliveryLog';
import FormField from './FormField';
import { openWebhookKeyModal } from './KeyReveal';
import RouteList from './RouteList';
import { branchesOfWebhookItem } from './routeTarget';
import UsageGuide from './UsageGuide';
import type { WebhookTopicOption } from './useWebhookTopics';

export type WebhookPanelTab = 'calls' | 'config';

const styles = stylex.create({
  instructions: {
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  saveBar: {
    paddingBlockStart: '12px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  toolbar: {
    paddingBlockEnd: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  value: {
    flex: '1',
    minInlineSize: 0,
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
      <Text weight={500}>{label}</Text>
      {extra}
    </Flexbox>
    {children}
  </Flexbox>
);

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
 * Unified webhook panel combining configuration (ingress URL & key, task instructions, unified
 * Channel targets including direct and group Channels, and collapsible execution settings) with
 * the call & delivery log.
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

  const [name, setName] = useState(item.name ?? '');
  const [instructions, setInstructions] = useState(item.instructions ?? '');
  const [topicMode, setTopicMode] = useState<GenericWebhookTopicMode>(source?.topicMode ?? 'new');
  const [autoApprove, setAutoApprove] = useState(source?.autoApprove ?? false);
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
  const branches = branchesOfWebhookItem(item);
  const showGraph = channelsEnabled && !!source && branches.length > 0;

  const currentTopicId = source?.topicMode === 'reuse' ? (source.topicId ?? null) : null;
  const topicChanged =
    topicMode === 'reuse'
      ? topicTouched && (topic?.id ?? null) !== currentTopicId
      : currentTopicId !== null;
  const isDirty =
    canConfigureGeneric &&
    (name.trim() !== (item.name ?? '') ||
      instructions.trim() !== (item.instructions ?? '') ||
      topicMode !== (source?.topicMode ?? 'new') ||
      topicChanged ||
      autoApprove !== (source?.autoApprove ?? false));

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
        name,
        topicId: topicMode === 'reuse' ? (topic?.id ?? null) : null,
        topicMode,
      });
      handleItemChange(updated);
      setName(updated.name ?? '');
      setInstructions(updated.instructions ?? '');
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
    <Flexbox gap={16}>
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
          <Text weight={500}>{t('webhook.panel.tabs.config')}</Text>
        )}
        <Flexbox horizontal align={'center'} gap={10}>
          {item.canManage && (
            <Flexbox horizontal align={'center'} gap={6}>
              <Tag color={isPaused ? undefined : 'success'}>
                {t(isPaused ? 'webhook.panel.statusPaused' : 'webhook.panel.statusActive')}
              </Tag>
              <Switch
                aria-label={t(isPaused ? 'webhook.actions.resume' : 'webhook.actions.pause')}
                checked={!isPaused}
                loading={switching}
                size={'small'}
                onChange={(checked) => void handleToggleActive(checked)}
              />
            </Flexbox>
          )}
          {canConfigureGeneric && activeTab === 'config' && (
            <Button
              disabled={isPaused}
              icon={SendIcon}
              loading={testing}
              size={'small'}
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
        <Flexbox gap={20}>
          {item.endpoint && (
            <Section
              label={t('webhook.endpoint.label')}
              extra={
                canConfigureGeneric ? (
                  <Button
                    icon={KeyRoundIcon}
                    size={'small'}
                    variant={'ghost'}
                    onClick={handleRotateKey}
                  >
                    {t('webhook.actions.rotate')}
                  </Button>
                ) : undefined
              }
            >
              <CopyableLabel
                wrap
                className={stylex.props(styles.value).className}
                value={item.endpoint}
              />
              <Accordion
                defaultValue={!item.lastDeliveryAt ? ['usage'] : []}
                indicatorPlacement={'start'}
                variant={'borderless'}
                items={[
                  {
                    children: <UsageGuide endpoint={item.endpoint} />,
                    key: 'usage',
                    title: t('webhook.actions.usage'),
                  },
                ]}
              />
            </Section>
          )}

          {canConfigureGeneric && (
            <FormField label={t('webhook.form.name.label')}>
              <Input
                maxLength={100}
                placeholder={t('webhook.form.name.placeholder')}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
          )}

          {showGraph && routes}

          {(!showGraph || taskExpanded) &&
            (canConfigureGeneric ? (
              <FormField
                label={t('webhook.form.instructions.label')}
                hint={t(
                  showGraph
                    ? 'webhook.form.instructions.hint'
                    : 'webhook.form.instructions.unifiedHint',
                )}
              >
                <TextArea
                  autoFocus={showGraph}
                  autoSize={{ maxRows: 8, minRows: 3 }}
                  maxLength={4000}
                  placeholder={t('webhook.form.instructions.placeholder')}
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                />
              </FormField>
            ) : (
              item.instructions && (
                <Section label={t('webhook.details.instructions')}>
                  <span {...stylex.props(styles.instructions)}>{item.instructions}</span>
                </Section>
              )
            ))}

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

          {saveError && (
            <InlineErrorText detail={saveError.detail}>{saveError.summary}</InlineErrorText>
          )}
          {isDirty && (
            <Flexbox horizontal gap={8} justify={'flex-end'} {...stylex.props(styles.saveBar)}>
              <Button disabled={saving} variant={'ghost'} onClick={resetForm}>
                {t('webhook.form.reset')}
              </Button>
              <Button loading={saving} variant={'primary'} onClick={() => void handleSave()}>
                {t('webhook.form.save')}
              </Button>
            </Flexbox>
          )}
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
    width: 'min(92vw, 840px)',
  });
