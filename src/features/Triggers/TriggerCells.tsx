'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import {
  ActionIcon,
  Button,
  Center,
  confirmModal,
  CopyButton,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Switch,
  Tag,
  Text,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  KeyRoundIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  WebhookIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { openWebhookFormModal } from '@/features/AgentWebhook/WebhookFormModal';
import ChannelTarget, { channelTargetOf } from '@/features/Automations/ChannelTarget';
import { summarizeArguments } from '@/features/Automations/formatArguments';
import { openRenameAutomationModal } from '@/features/Automations/RenameAutomationModal';
import { useAutomationRowActions } from '@/features/Automations/useAutomationRowActions';
import ConnectorBrandIcon from '@/features/Connectors/ConnectorBrandIcon';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';

import { openTriggerKeyModal } from './TriggerKeyPanel';

const styles = stylex.create({
  iconTile: {
    flex: 'none',
    inlineSize: '32px',
    blockSize: '32px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  source: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sourceEvent: { fontFamily: cssVar.fontFamilyCode },
  topicLink: {
    overflow: 'hidden',
    display: 'block',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorLink },
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

/** Trigger name + source icon + concise source subtitle (no internal technical identifier noise). */
export const TriggerSourceCell = ({ item }: { item: InboundWebhookItem }) => {
  const { t } = useTranslation(['setting', 'agent']);
  const { connector, source } = item;

  if (source.kind === 'mcp_events') {
    const name = item.name?.trim() || source.eventName;
    const args = summarizeArguments(source.arguments);
    const parts = [
      connector?.name,
      name === source.eventName ? undefined : source.eventName,
      args &&
        (args.more > 0
          ? t('automations.source.moreArgs', { count: args.more, text: args.text })
          : args.text),
    ].filter(Boolean);

    return (
      <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0, overflow: 'hidden' }}>
        <Center {...stylex.props(styles.iconTile)}>
          <ConnectorBrandIcon
            avatar={connector?.avatar}
            identifier={connector?.identifier ?? ''}
            name={connector?.name}
            size={20}
          />
        </Center>
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text
              ellipsis
              weight={500}
              className={
                name === source.eventName ? stylex.props(styles.sourceEvent).className : undefined
              }
            >
              {name}
            </Text>
          </Flexbox>
          {parts.length > 0 && (
            <span title={parts.join(' · ')} {...stylex.props(styles.source)}>
              {parts.join(' · ')}
            </span>
          )}
        </Flexbox>
      </Flexbox>
    );
  }

  const name = item.name?.trim() || t('webhook.defaultName', { ns: 'agent' });
  const subtitle = item.instructions?.trim() || t('triggers.kind.webhookSubtitle');

  return (
    <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0, overflow: 'hidden' }}>
      <Center {...stylex.props(styles.iconTile)}>
        <Icon icon={WebhookIcon} size={18} />
      </Center>
      <Flexbox gap={2} style={{ minWidth: 0 }}>
        <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
          <Text ellipsis weight={500}>
            {name}
          </Text>
          {source.autoApprove && (
            <Tag color={'warning'}>{t('webhook.autoApproveTag', { ns: 'agent' })}</Tag>
          )}
        </Flexbox>
        <span title={subtitle} {...stylex.props(styles.source)}>
          {t('triggers.kind.webhook')} · {subtitle}
        </span>
      </Flexbox>
    </Flexbox>
  );
};

/** Output destination line shared by both Agent-scoped and Global-scoped views. */
export const TriggerOutputLine = ({ item }: { item: InboundWebhookItem }) => {
  const { t } = useTranslation(['setting', 'agent']);
  const { agent, source, topic } = item;

  if (channelTargetOf(item)) return <ChannelTarget item={item} />;

  if (source.kind === 'generic') {
    if (source.topicMode === 'reuse') {
      if (topic && agent) {
        const topicTitle = topic.title?.trim() || t('webhook.topic.untitled', { ns: 'agent' });
        return (
          <WorkspaceLink
            title={topicTitle}
            to={AGENT_CHAT_TOPIC_URL(agent.id, topic.id)}
            {...stylex.props(styles.topicLink)}
            onClick={(event) => event.stopPropagation()}
          >
            {t('webhook.topic.continues', { ns: 'agent', title: topicTitle })}
          </WorkspaceLink>
        );
      }
      if (source.topicId && !topic) {
        return (
          <span {...stylex.props(styles.source)}>
            {t('webhook.topic.pickedGone', { ns: 'agent' })}
          </span>
        );
      }
      return <span {...stylex.props(styles.source)}>{t('triggers.output.sharedTopic')}</span>;
    }
    return <span {...stylex.props(styles.source)}>{t('triggers.output.newTopic')}</span>;
  }

  if (agent && topic) {
    const topicTitle = topic.title?.trim() || t('automations.untitledTopic');
    return (
      <WorkspaceLink
        title={topicTitle}
        to={AGENT_CHAT_TOPIC_URL(agent.id, topic.id)}
        {...stylex.props(styles.topicLink)}
        onClick={(event) => event.stopPropagation()}
      >
        {topicTitle}
      </WorkspaceLink>
    );
  }

  return <span {...stylex.props(styles.muted)}>--</span>;
};

/** Agent (when global) + output destination cell. */
export const TriggerTargetCell = ({
  item,
  showAgent,
}: {
  item: InboundWebhookItem;
  showAgent: boolean;
}) => {
  const { t } = useTranslation(['setting', 'chat']);
  const { agent } = item;

  if (!showAgent) return <TriggerOutputLine item={item} />;
  if (!agent) return <span {...stylex.props(styles.muted)}>--</span>;

  const agentName = agentDisplayName(agent, t('untitledAgent', { ns: 'chat' }));

  return (
    <Flexbox gap={2} style={{ minWidth: 0 }}>
      <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
        <AgentAvatar
          agentId={agent.id}
          avatar={agent.avatar}
          background={agent.backgroundColor ?? undefined}
          name={agentName}
          size={18}
          style={{ flex: 'none' }}
        />
        <Text ellipsis>{agentName}</Text>
      </Flexbox>
      <TriggerOutputLine item={item} />
    </Flexbox>
  );
};

interface TriggerRowActionsProps {
  item: InboundWebhookItem;
  onChange: (item: InboundWebhookItem) => void;
  onOpenActivity?: (item: InboundWebhookItem) => void;
  onRemoved: (id: string) => void;
}

/** Inline quick actions per row, tailored cleanly to App Event vs Webhook. */
export const TriggerRowActions = ({
  item,
  onChange,
  onOpenActivity,
  onRemoved,
}: TriggerRowActionsProps) => {
  if (item.source.kind === 'mcp_events') {
    return <AppEventRowActions item={item} onChange={onChange} onRemoved={onRemoved} />;
  }
  return (
    <WebhookRowActions
      item={item}
      onChange={onChange}
      onOpenActivity={onOpenActivity}
      onRemoved={onRemoved}
    />
  );
};

const AppEventRowActions = ({
  item,
  onChange,
  onRemoved,
}: {
  item: InboundWebhookItem;
  onChange: (item: InboundWebhookItem) => void;
  onRemoved: (id: string) => void;
}) => {
  const { t } = useTranslation('setting');
  const { canRename, check, checking, confirmDelete, rename } = useAutomationRowActions(item, {
    onChecked: onChange,
    onRemoved,
  });

  const noPermission = item.canManage ? undefined : t('automations.actions.noPermission');
  const menu: DropdownItem[] = [
    ...(canRename
      ? ([
          {
            icon: <Icon icon={PencilIcon} />,
            key: 'rename',
            label: t('automations.actions.rename'),
            onClick: rename,
          },
          { type: 'divider' },
        ] satisfies DropdownItem[])
      : []),
    {
      danger: true,
      disabled: !item.canManage,
      icon: <Icon icon={Trash2Icon} />,
      key: 'delete',
      label: t('automations.actions.delete'),
      onClick: confirmDelete,
    },
  ];

  return (
    <Flexbox horizontal align={'center'} gap={4} onClick={(event) => event.stopPropagation()}>
      {item.canCheck && (
        <Tooltip title={noPermission ?? t('automations.actions.checkTooltip')}>
          <Button
            disabled={!item.canManage}
            icon={<Icon icon={RefreshCwIcon} />}
            loading={checking}
            size={'small'}
            onClick={check}
          >
            {t('automations.actions.check')}
          </Button>
        </Tooltip>
      )}
      <DropdownMenu items={menu} placement={'bottomRight'}>
        <ActionIcon
          aria-label={t('automations.actions.more')}
          icon={MoreHorizontalIcon}
          size={'small'}
          title={t('automations.actions.more')}
        />
      </DropdownMenu>
    </Flexbox>
  );
};

const WebhookRowActions = ({
  item,
  onChange,
  onOpenActivity,
  onRemoved,
}: TriggerRowActionsProps) => {
  const { t } = useTranslation(['agent', 'setting']);
  const [pendingActive, setPendingActive] = useState<boolean>();
  const [testing, setTesting] = useState(false);

  const source = item.source.kind === 'generic' ? item.source : undefined;
  const readOnly = !!source?.delivery;
  const canConfigure = item.canConfigure && !readOnly;
  const active = pendingActive ?? item.status !== 'paused';
  const name = item.name?.trim() || t('webhook.defaultName');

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

  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await inboundWebhookService.sendTest(item.id);
      if (result.accepted) {
        toast.success(t('webhook.test.sent'));
        onOpenActivity?.(item);
      } else {
        toast.error(t(result.status === 409 ? 'webhook.test.paused' : 'webhook.test.failed'));
      }
    } catch {
      toast.error(t('webhook.test.failed'));
    } finally {
      setTesting(false);
    }
  };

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
          if (rotated.item.endpoint) {
            openTriggerKeyModal({ endpoint: rotated.item.endpoint, secret: rotated.secret });
          }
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

  const rename = () =>
    openRenameAutomationModal({
      currentName: item.name ?? '',
      fallback: t('webhook.defaultName'),
      onSubmit: async (next) => {
        try {
          onChange(await inboundWebhookService.update(item.id, { name: next }));
          toast.success(t('webhook.renamed'));
          return undefined;
        } catch {
          return t('webhook.updateFailed');
        }
      },
      title: t('webhook.actions.rename'),
    });

  const menu: DropdownItem[] = [
    ...(item.canConfigure
      ? ([
          {
            disabled: item.status === 'paused' || testing,
            icon: <Icon icon={SendIcon} />,
            key: 'test',
            label: t('webhook.actions.test'),
            onClick: () => void sendTest(),
          },
        ] satisfies DropdownItem[])
      : []),
    ...(item.canConfigure && readOnly
      ? ([
          {
            icon: <Icon icon={PencilIcon} />,
            key: 'rename',
            label: t('webhook.actions.rename'),
            onClick: rename,
          },
          { type: 'divider' },
        ] satisfies DropdownItem[])
      : []),
    ...(canConfigure && item.agent
      ? ([
          {
            icon: <Icon icon={PencilIcon} />,
            key: 'edit',
            label: t('webhook.actions.edit'),
            onClick: () =>
              openWebhookFormModal({ agentId: item.agent!.id, item, onSaved: onChange }),
          },
          {
            icon: <Icon icon={KeyRoundIcon} />,
            key: 'rotate',
            label: t('webhook.actions.rotate'),
            onClick: rotate,
          },
          { type: 'divider' },
        ] satisfies DropdownItem[])
      : []),
    {
      danger: true,
      disabled: !item.canManage,
      icon: <Icon icon={Trash2Icon} />,
      key: 'delete',
      label: t('webhook.actions.delete'),
      onClick: remove,
    },
  ];

  return (
    <Flexbox horizontal align={'center'} gap={6} onClick={(event) => event.stopPropagation()}>
      {item.endpoint && (
        <CopyButton
          content={item.endpoint}
          size={'small'}
          title={t('triggers.actions.copyUrl', { ns: 'setting' })}
        />
      )}
      {item.canManage && !readOnly && (
        <Switch
          checked={active}
          loading={pendingActive !== undefined}
          size={'small'}
          title={t(active ? 'webhook.actions.pause' : 'webhook.actions.resume')}
          onChange={setActive}
        />
      )}
      {item.canManage && (
        <DropdownMenu items={menu} placement={'bottomRight'}>
          <ActionIcon
            aria-label={t('webhook.actions.more')}
            icon={MoreHorizontalIcon}
            size={'small'}
            title={t('webhook.actions.more')}
          />
        </DropdownMenu>
      )}
    </Flexbox>
  );
};
