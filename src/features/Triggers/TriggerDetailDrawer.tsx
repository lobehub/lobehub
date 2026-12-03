'use client';

import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import {
  Alert,
  Button,
  Center,
  confirmModal,
  Drawer,
  Flexbox,
  Icon,
  Segmented,
  Switch,
  Tabs,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PencilIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  WebhookIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import CopyableLabel from '@/components/CopyableLabel';
import UsageGuide from '@/features/AgentWebhook/UsageGuide';
import { openWebhookFormModal } from '@/features/AgentWebhook/WebhookFormModal';
import {
  AutomationStatusReason,
  AutomationStatusTag,
} from '@/features/Automations/AutomationStatus';
import { summarizeArguments } from '@/features/Automations/formatArguments';
import { useAutomationRowActions } from '@/features/Automations/useAutomationRowActions';
import ConnectorBrandIcon from '@/features/Connectors/ConnectorBrandIcon';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { densityTokens } from '@/styles/density.stylex';

import { TriggerOutputLine } from './TriggerCells';
import { TriggerDeliveryLog } from './TriggerDeliveryLog';
import { openTriggerKeyModal } from './TriggerKeyPanel';

const styles = stylex.create({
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
  codeValue: {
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
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  iconTile: {
    flex: 'none',
    inlineSize: '32px',
    blockSize: '32px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  instructionsBox: {
    paddingBlock: '12px',
    paddingInline: '12px',
    borderRadius: cssVar.borderRadius,
    fontSize: '13px',
    lineHeight: 1.6,
    whiteSpace: 'pre-wrap',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  kvLabel: {
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  section: {
    paddingBlock: '16px',
    paddingInline: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
});

export type TriggerDrawerTab = 'activity' | 'overview';

export interface TriggerDetailDrawerProps {
  defaultTab?: TriggerDrawerTab;
  item: InboundWebhookItem | null;
  onChange: (item: InboundWebhookItem) => void;
  onClose: () => void;
  onRemoved: (id: string) => void;
}

const DrawerBody = ({
  defaultTab = 'overview',
  item,
  onChange,
  onClose,
  onRemoved,
}: Omit<TriggerDetailDrawerProps, 'item'> & { item: InboundWebhookItem }) => {
  const { t } = useTranslation(['setting', 'agent', 'chat']);
  const [tab, setTab] = useState<TriggerDrawerTab>(defaultTab);
  const [connectMode, setConnectMode] = useState<'developer' | 'urlOnly'>('urlOnly');
  const [pendingActive, setPendingActive] = useState<boolean>();
  const [testing, setTesting] = useState(false);
  const [logVersion, setLogVersion] = useState(0);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const source = item.source.kind === 'generic' ? item.source : undefined;
  const isWebhook = !!source;
  const readOnlyWebhook = !!source?.delivery;
  const canConfigureWebhook = isWebhook && item.canConfigure && !readOnlyWebhook;
  const active = pendingActive ?? item.status !== 'paused';

  const appEventActions = useAutomationRowActions(item, {
    onChecked: onChange,
    onRemoved: (id) => {
      onRemoved(id);
      onClose();
    },
  });

  const setActive = async (next: boolean) => {
    setPendingActive(next);
    try {
      onChange(await inboundWebhookService.update(item.id, { paused: !next }));
      toast.success(t(next ? 'webhook.resumed' : 'webhook.paused', { ns: 'agent' }));
    } catch {
      toast.error(t('webhook.updateFailed', { ns: 'agent' }));
    } finally {
      setPendingActive(undefined);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await inboundWebhookService.sendTest(item.id);
      if (result.accepted) {
        toast.success(t('webhook.test.sent', { ns: 'agent' }));
        setTab('activity');
        setLogVersion((v) => v + 1);
      } else {
        toast.error(
          t(result.status === 409 ? 'webhook.test.paused' : 'webhook.test.failed', {
            ns: 'agent',
          }),
        );
      }
    } catch {
      toast.error(t('webhook.test.failed', { ns: 'agent' }));
    } finally {
      setTesting(false);
    }
  };

  const rotateKey = () =>
    confirmModal({
      cancelText: t('webhook.cancel', { ns: 'agent' }),
      content: t('webhook.rotate.content', { ns: 'agent' }),
      okButtonProps: { danger: true },
      okText: t('webhook.rotate.ok', { ns: 'agent' }),
      onOk: async () => {
        try {
          const rotated = await inboundWebhookService.rotateToken(item.id);
          onChange(rotated.item);
          if (rotated.item.endpoint) {
            openTriggerKeyModal({
              defaultMode: connectMode === 'urlOnly' ? 'singleUrl' : 'header',
              endpoint: rotated.item.endpoint,
              secret: rotated.secret,
            });
          }
        } catch {
          toast.error(t('webhook.updateFailed', { ns: 'agent' }));
        }
      },
      title: t('webhook.rotate.title', { ns: 'agent' }),
    });

  const deleteWebhook = () =>
    confirmModal({
      cancelText: t('webhook.cancel', { ns: 'agent' }),
      content: t('webhook.delete.content', {
        name: item.name?.trim() || t('webhook.defaultName', { ns: 'agent' }),
        ns: 'agent',
      }),
      okButtonProps: { danger: true },
      okText: t('webhook.delete.ok', { ns: 'agent' }),
      onOk: async () => {
        try {
          await inboundWebhookService.delete(item.id);
          onRemoved(item.id);
          onClose();
          toast.success(t('webhook.delete.done', { ns: 'agent' }));
        } catch {
          toast.error(t('webhook.delete.failed', { ns: 'agent' }));
        }
      },
      title: t('webhook.delete.title', { ns: 'agent' }),
    });

  const argsSummary =
    item.source.kind === 'mcp_events' ? summarizeArguments(item.source.arguments) : undefined;

  return (
    <Flexbox gap={16}>
      {/* Top status bar */}
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
          <AutomationStatusTag item={item} />
          <Tag>{t(isWebhook ? 'triggers.kind.webhook' : 'triggers.kind.appEvent')}</Tag>
          {source?.autoApprove && (
            <Tag color={'warning'}>{t('webhook.autoApproveTag', { ns: 'agent' })}</Tag>
          )}
        </Flexbox>

        <Flexbox horizontal align={'center'} gap={8}>
          {isWebhook && item.canConfigure && (
            <Button
              disabled={item.status === 'paused'}
              icon={SendIcon}
              loading={testing}
              size={'small'}
              onClick={() => void sendTest()}
            >
              {t('webhook.actions.test', { ns: 'agent' })}
            </Button>
          )}
          {!isWebhook && item.canCheck && (
            <Button
              disabled={!item.canManage}
              icon={RefreshCwIcon}
              loading={appEventActions.checking}
              size={'small'}
              onClick={appEventActions.check}
            >
              {t('automations.actions.check')}
            </Button>
          )}
          {isWebhook && item.canManage && !readOnlyWebhook && (
            <Switch
              checked={active}
              loading={pendingActive !== undefined}
              size={'small'}
              title={t(active ? 'webhook.actions.pause' : 'webhook.actions.resume', {
                ns: 'agent',
              })}
              onChange={setActive}
            />
          )}
        </Flexbox>
      </Flexbox>

      <AutomationStatusReason connector={item.connector} item={item} />

      <Tabs
        activeKey={tab}
        items={[
          { key: 'overview', label: t('triggers.drawer.overview') },
          { key: 'activity', label: t('triggers.drawer.activity') },
        ]}
        onChange={(key) => setTab(key as TriggerDrawerTab)}
      />

      {tab === 'overview' ? (
        <Flexbox gap={16}>
          {/* Webhook connection panel */}
          {isWebhook && item.endpoint && (
            <Flexbox gap={12} {...stylex.props(styles.section)}>
              <Flexbox horizontal align={'center'} justify={'space-between'}>
                <Text weight={500}>{t('triggers.drawer.connectionTitle')}</Text>
                {canConfigureWebhook && (
                  <Button icon={KeyRoundIcon} size={'small'} variant={'ghost'} onClick={rotateKey}>
                    {t('webhook.actions.rotate', { ns: 'agent' })}
                  </Button>
                )}
              </Flexbox>
              <span {...stylex.props(styles.hint)}>{t('triggers.drawer.connectionDesc')}</span>

              <Segmented
                block
                size={'small'}
                value={connectMode}
                options={[
                  { label: t('triggers.keyPanel.singleUrlTab'), value: 'urlOnly' },
                  { label: t('triggers.keyPanel.headerTab'), value: 'developer' },
                ]}
                onChange={(value) => setConnectMode(value as 'developer' | 'urlOnly')}
              />

              {connectMode === 'urlOnly' ? (
                <Flexbox gap={10}>
                  <CopyableLabel
                    wrap
                    className={stylex.props(styles.codeValue).className}
                    value={`${item.endpoint}?key=<YOUR_KEY>`}
                  />
                  <Alert
                    showIcon
                    description={t('triggers.drawer.urlOnlyMissingKey')}
                    type={'info'}
                  />
                </Flexbox>
              ) : (
                <Flexbox gap={10}>
                  <CopyableLabel
                    wrap
                    className={stylex.props(styles.codeValue).className}
                    value={item.endpoint}
                  />
                  <UsageGuide endpoint={item.endpoint} />
                </Flexbox>
              )}
            </Flexbox>
          )}

          {/* App Event source details */}
          {item.source.kind === 'mcp_events' && (
            <Flexbox gap={12} {...stylex.props(styles.section)}>
              {item.connector && (
                <Flexbox gap={4}>
                  <span {...stylex.props(styles.kvLabel)}>{t('triggers.drawer.connector')}</span>
                  <Flexbox horizontal align={'center'} gap={8}>
                    <ConnectorBrandIcon
                      avatar={item.connector.avatar}
                      identifier={item.connector.identifier}
                      name={item.connector.name}
                      size={18}
                    />
                    <Text weight={500}>{item.connector.name}</Text>
                  </Flexbox>
                </Flexbox>
              )}

              <Flexbox gap={4}>
                <span {...stylex.props(styles.kvLabel)}>{t('triggers.drawer.event')}</span>
                <Text code>{item.source.eventName}</Text>
              </Flexbox>

              {argsSummary && (
                <Flexbox gap={4}>
                  <span {...stylex.props(styles.kvLabel)}>{t('triggers.drawer.filterArgs')}</span>
                  <Text style={{ fontSize: 13 }}>{argsSummary.text}</Text>
                </Flexbox>
              )}

              <Alert showIcon description={t('triggers.drawer.readOnlyAppEvent')} type={'info'} />
            </Flexbox>
          )}

          {/* Task & destination */}
          <Flexbox gap={12} {...stylex.props(styles.section)}>
            <Flexbox horizontal align={'center'} justify={'space-between'}>
              <Text weight={500}>{t('triggers.drawer.instructions')}</Text>
              {canConfigureWebhook && item.agent && (
                <Button
                  icon={PencilIcon}
                  size={'small'}
                  variant={'ghost'}
                  onClick={() =>
                    openWebhookFormModal({ agentId: item.agent!.id, item, onSaved: onChange })
                  }
                >
                  {t('webhook.actions.edit', { ns: 'agent' })}
                </Button>
              )}
            </Flexbox>

            {item.instructions ? (
              <div {...stylex.props(styles.instructionsBox)}>{item.instructions}</div>
            ) : (
              <span {...stylex.props(styles.hint)}>{t('triggers.drawer.noInstructions')}</span>
            )}

            {item.agent && (
              <Flexbox gap={4}>
                <span {...stylex.props(styles.kvLabel)}>{t('triggers.create.agentLabel')}</span>
                <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
                  <Flexbox horizontal align={'center'} gap={8}>
                    <AgentAvatar
                      agentId={item.agent.id}
                      avatar={item.agent.avatar}
                      background={item.agent.backgroundColor ?? undefined}
                      name={agentDisplayName(item.agent, t('untitledAgent', { ns: 'chat' }))}
                      size={20}
                    />
                    <Text>{agentDisplayName(item.agent, t('untitledAgent', { ns: 'chat' }))}</Text>
                  </Flexbox>
                  <WorkspaceLink to={`/agent/${item.agent.id}`}>
                    <Button icon={MessageSquareIcon} size={'small'} variant={'ghost'}>
                      {t('triggers.actions.openChat')}
                    </Button>
                  </WorkspaceLink>
                </Flexbox>
              </Flexbox>
            )}

            <Flexbox gap={4}>
              <span {...stylex.props(styles.kvLabel)}>{t('triggers.drawer.output')}</span>
              <TriggerOutputLine item={item} />
              {readOnlyWebhook && (
                <span {...stylex.props(styles.hint)}>
                  {t('webhook.channel.readOnly', { ns: 'agent' })}
                </span>
              )}
            </Flexbox>
          </Flexbox>

          {/* Advanced technical metadata (collapsed by default) */}
          {isWebhook && (
            <Flexbox gap={10} {...stylex.props(styles.section)}>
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
                  <Text style={{ fontSize: 12 }} weight={500}>
                    {t('triggers.drawer.technicalId')}
                  </Text>
                  <CopyableLabel
                    className={stylex.props(styles.codeValue).className}
                    value={item.identifier}
                  />
                  <span {...stylex.props(styles.hint)}>{t('triggers.drawer.technicalIdHint')}</span>
                </Flexbox>
              )}
            </Flexbox>
          )}

          {/* Danger zone */}
          {item.canManage && (
            <Flexbox horizontal justify={'flex-end'}>
              <Button
                danger
                icon={Trash2Icon}
                size={'small'}
                variant={'text'}
                onClick={isWebhook ? deleteWebhook : appEventActions.confirmDelete}
              >
                {t(isWebhook ? 'webhook.actions.delete' : 'automations.actions.delete', {
                  ns: isWebhook ? 'agent' : 'setting',
                })}
              </Button>
            </Flexbox>
          )}
        </Flexbox>
      ) : (
        <TriggerDeliveryLog
          agentId={item.agent?.id ?? ''}
          key={`${item.id}-${logVersion}`}
          triggerId={item.id}
        />
      )}
    </Flexbox>
  );
};

/** Right-side detail drawer for inspecting, connecting, editing, and debugging any Trigger. */
export const TriggerDetailDrawer = ({
  defaultTab,
  item,
  onChange,
  onClose,
  onRemoved,
}: TriggerDetailDrawerProps) => {
  const { t } = useTranslation(['agent', 'setting']);
  const isWebhook = item?.source.kind === 'generic';
  const title = item
    ? isWebhook
      ? item.name?.trim() || t('webhook.defaultName')
      : item.name?.trim() || (item.source.kind === 'mcp_events' ? item.source.eventName : '')
    : '';

  return (
    <Drawer
      open={!!item}
      width={600}
      title={
        item ? (
          <Flexbox horizontal align={'center'} gap={10} style={{ minWidth: 0 }}>
            <Center {...stylex.props(styles.iconTile)}>
              {isWebhook ? (
                <Icon icon={WebhookIcon} size={18} />
              ) : (
                <ConnectorBrandIcon
                  avatar={item.connector?.avatar}
                  identifier={item.connector?.identifier ?? ''}
                  name={item.connector?.name}
                  size={20}
                />
              )}
            </Center>
            <Text ellipsis weight={600}>
              {title}
            </Text>
          </Flexbox>
        ) : undefined
      }
      onClose={onClose}
    >
      {item && (
        <DrawerBody
          defaultTab={defaultTab}
          item={item}
          key={`${item.id}-${defaultTab ?? 'overview'}`}
          onChange={onChange}
          onClose={onClose}
          onRemoved={onRemoved}
        />
      )}
    </Drawer>
  );
};
