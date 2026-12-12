'use client';

import { AGENT_CHANNEL_RUN_TOPIC_URL, AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import {
  ActionIcon,
  Alert,
  Button,
  Center,
  confirmModal,
  createModal,
  Empty,
  Flexbox,
  Highlighter,
  Tag,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { t as translate } from 'i18next';
import { InboxIcon, KeyRoundIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import CopyableLabel from '@/components/CopyableLabel';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import { ICON_SIZE } from '@/const/iconSize';
import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import SectionHeader from '@/features/AgentMail/SectionHeader';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useClientDataSWR } from '@/libs/swr';
import {
  type AgentInboxKey,
  type AgentInboxOpenRun,
  agentInboxService,
} from '@/services/agentInbox';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { buildInboxInvite } from './invite';

dayjs.extend(relativeTime);

const PageSkeleton = createSurfaceSkeleton('list');

const styles = stylex.create({
  card: {
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
  endpoint: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  link: {
    flex: 'none',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorLink },
  },
  meta: { fontSize: '12px', color: cssVar.colorTextSecondary },
  prompt: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    fontSize: '13px',
    lineHeight: 1.6,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
});

/** One message waiting on the agent: whether it has been taken, when it came, and what it asks. */
const RunItem = ({ agentId, run }: { agentId: string; run: AgentInboxOpenRun }) => {
  const { t } = useTranslation('agent');
  const meta = [
    t(run.channel ? 'inbox.run.fromChannel' : 'inbox.run.fromChat'),
    t('inbox.run.queuedAt', { time: dayjs(run.queuedAt).fromNow() }),
    run.state === 'taken' && run.takenAt
      ? t('inbox.run.takenAt', { time: dayjs(run.takenAt).fromNow() })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Flexbox gap={8} {...stylex.props(styles.card)}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          <Tag color={run.state === 'taken' ? 'processing' : 'warning'}>
            {t(run.state === 'taken' ? 'inbox.run.taken' : 'inbox.run.pending')}
          </Tag>
          <span {...stylex.props(styles.meta)}>{meta}</span>
        </Flexbox>
        {run.topicId && (
          <WorkspaceLink
            {...stylex.props(styles.link)}
            to={
              run.channel
                ? AGENT_CHANNEL_RUN_TOPIC_URL(agentId, run.topicId)
                : AGENT_CHAT_TOPIC_URL(agentId, run.topicId)
            }
          >
            {t('inbox.run.open')}
          </WorkspaceLink>
        )}
      </Flexbox>
      <div {...stylex.props(styles.prompt)}>{run.prompt}</div>
    </Flexbox>
  );
};

/** One inbox key: its name, when it expires and when it was last used. */
const KeyItem = ({ item, onRevoke }: { item: AgentInboxKey; onRevoke?: () => void }) => {
  const { t } = useTranslation('agent');
  const expired = !!item.expiresAt && dayjs(item.expiresAt).isBefore(dayjs());
  const meta = [
    item.expiresAt
      ? t(expired ? 'inbox.keys.expired' : 'inbox.keys.expiresAt', {
          date: dayjs(item.expiresAt).format('YYYY-MM-DD'),
        })
      : undefined,
    item.lastUsedAt
      ? t('inbox.keys.lastUsed', { time: dayjs(item.lastUsedAt).fromNow() })
      : t('inbox.keys.neverUsed'),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.card)}>
      <KeyRoundIcon size={ICON_SIZE.md} />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text ellipsis weight={500}>
          {item.name}
        </Text>
        <span {...stylex.props(styles.meta)}>{meta}</span>
      </Flexbox>
      {(expired || !item.enabled) && <Tag>{t('inbox.keys.inactive')}</Tag>}
      {onRevoke && (
        <ActionIcon
          icon={Trash2Icon}
          size={'small'}
          title={t('inbox.keys.revoke.ok')}
          onClick={onRevoke}
        />
      )}
    </Flexbox>
  );
};

/** The new key and the message to hand the agent, shown once. */
const NewKey = ({ invite, secret }: { invite: string; secret: string }) => {
  const { t } = useTranslation('agent');
  const { close } = useModalContext();

  return (
    <Flexbox gap={16}>
      <Alert showIcon description={t('inbox.keys.created.onceHint')} type={'warning'} />
      <Flexbox gap={6}>
        <Text weight={500}>{t('inbox.keys.created.key')}</Text>
        <CopyableLabel wrap className={stylex.props(styles.endpoint).className} value={secret} />
      </Flexbox>
      <Flexbox gap={6}>
        <Text weight={500}>{t('inbox.keys.created.invite')}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('inbox.keys.created.inviteHint')}
        </Text>
        <Highlighter wrap language={'markdown'}>
          {invite}
        </Highlighter>
      </Flexbox>
      <Button block variant={'primary'} onClick={() => close()}>
        {t('inbox.keys.created.done')}
      </Button>
    </Flexbox>
  );
};

const openNewKeyModal = (props: { invite: string; secret: string }) =>
  createModal({
    content: <NewKey {...props} />,
    footer: null,
    // A click on the mask would close it with the key unseen; the button is the way out.
    maskClosable: false,
    styles: { content: { paddingBlock: 16, paddingInline: 24 } },
    title: translate('inbox.keys.created.title', { ns: 'agent' }),
    width: 'min(90vw, 600px)',
  });

interface AgentInboxProps {
  agentId: string;
  /** Read-only member: the inbox stays visible, no key can be issued or revoked. */
  disabled?: boolean;
}

/**
 * A hosted External Agent's inbox. The agent runs on its own platform, so what is sent to it waits
 * here until it takes it with its inbox key and posts the reply. The page shows what is waiting and
 * the keys that speak for the agent; issuing a key is its one primary action.
 */
const InboxPage = ({ agentId, disabled }: AgentInboxProps) => {
  // The `agent` namespace loads lazily; painting before it arrives would show raw keys.
  const { t, ready } = useTranslation('agent');
  const agentName = useAgentStore((s) => agentSelectors.getAgentMetaById(agentId)(s).title);
  const [creating, setCreating] = useState(false);
  const { data, error, isLoading, mutate } = useClientDataSWR(['agent-inbox', agentId], () =>
    agentInboxService.overview(agentId),
  );

  if (!ready) return <PageSkeleton />;

  const createKey = async () => {
    setCreating(true);
    try {
      const created = await agentInboxService.createKey(agentId);
      await mutate();
      openNewKeyModal({
        invite: buildInboxInvite({
          endpoint: data?.endpoint ?? '',
          expiresAt: created.expiresAt,
          key: created.key,
          name: agentName || created.name.replace(/ inbox$/, ''),
        }),
        secret: created.key,
      });
    } catch {
      toast.error(t('inbox.keys.createFailed'));
    } finally {
      setCreating(false);
    }
  };

  const revokeKey = (item: AgentInboxKey) =>
    confirmModal({
      cancelText: t('inbox.keys.revoke.cancel'),
      content: t('inbox.keys.revoke.content', { name: item.name }),
      okButtonProps: { danger: true },
      okText: t('inbox.keys.revoke.ok'),
      onOk: async () => {
        try {
          await agentInboxService.revokeKey(item.id);
          await mutate();
          toast.success(t('inbox.keys.revoke.done'));
        } catch {
          toast.error(t('inbox.keys.revoke.failed'));
        }
      },
      title: t('inbox.keys.revoke.title'),
    });

  const runs = data?.runs ?? [];
  const keys = data?.keys ?? [];

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        left={<AgentBreadcrumb agentId={agentId} />}
        // `relative` anchors the absolutely-centered switcher below.
        style={{ position: 'relative' }}
        styles={{
          center: AGENT_PROFILE_TABS_CENTER_STYLE,
          left: { minWidth: 0, paddingInlineStart: 8 },
        }}
      >
        <AgentProfileTabs active={'inbox'} agentId={agentId} />
      </NavHeader>
      <Flexbox flex={1} style={{ overflowY: 'auto' }} width={'100%'}>
        <WideScreenContainer>
          <Flexbox gap={16} paddingBlock={16}>
            <Text type={'secondary'}>{t('inbox.desc')}</Text>
            <AsyncBoundary
              data={data}
              error={error}
              errorVariant={'block'}
              isLoading={isLoading}
              onRetry={() => void mutate()}
            >
              <Flexbox gap={32}>
                <Flexbox gap={12}>
                  <SectionHeader
                    title={t('inbox.runs.title')}
                    extra={
                      runs.length > 0 ? (
                        <span {...stylex.props(styles.meta)}>
                          {t('inbox.runs.count', { count: runs.length })}
                        </span>
                      ) : undefined
                    }
                  />
                  {runs.length === 0 ? (
                    <Center paddingBlock={32}>
                      <Empty
                        description={t('inbox.runs.empty.desc')}
                        descriptionProps={{ style: { maxWidth: '48ch' } }}
                        icon={InboxIcon}
                        title={t('inbox.runs.empty.title')}
                      />
                    </Center>
                  ) : (
                    <Flexbox gap={8}>
                      {runs.map((run) => (
                        <RunItem agentId={agentId} key={run.id} run={run} />
                      ))}
                      <span {...stylex.props(styles.meta)}>{t('inbox.runs.expiryHint')}</span>
                    </Flexbox>
                  )}
                </Flexbox>

                <Flexbox gap={12}>
                  <SectionHeader
                    title={t('inbox.keys.title')}
                    extra={
                      !disabled && (
                        <Button
                          icon={PlusIcon}
                          loading={creating}
                          size={'small'}
                          onClick={() => void createKey()}
                        >
                          {t('inbox.keys.create')}
                        </Button>
                      )
                    }
                  />
                  <Text fontSize={12} type={'secondary'}>
                    {t('inbox.keys.desc')}
                  </Text>
                  {data?.endpoint && (
                    <Flexbox gap={6}>
                      <Text weight={500}>{t('inbox.endpoint.label')}</Text>
                      <CopyableLabel
                        wrap
                        className={stylex.props(styles.endpoint).className}
                        value={data.endpoint}
                      />
                    </Flexbox>
                  )}
                  {keys.length === 0 ? (
                    <Text fontSize={12} type={'secondary'}>
                      {t('inbox.keys.empty')}
                    </Text>
                  ) : (
                    <Flexbox gap={8}>
                      {keys.map((item) => (
                        <KeyItem
                          item={item}
                          key={item.id}
                          onRevoke={disabled ? undefined : () => revokeKey(item)}
                        />
                      ))}
                    </Flexbox>
                  )}
                </Flexbox>
              </Flexbox>
            </AsyncBoundary>
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};

/** Keyed so nothing opened on one agent's page carries over to another's. */
const AgentInbox = (props: AgentInboxProps) => <InboxPage key={props.agentId} {...props} />;

export default AgentInbox;
