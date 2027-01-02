import { GROUP_CHAT_TOPIC_URL } from '@lobechat/const';
import type { ChatTopicStatus } from '@lobechat/types';
import { Flexbox, Icon, Skeleton, Tag, Text, Tooltip, useTheme } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { HashIcon, MessageSquareDashed } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import { memo, Suspense, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import DotsLoading from '@/components/DotsLoading';
import { TOPIC_STATUS_VISUALS } from '@/components/ExecutionStatus';
import RingLoadingIcon from '@/components/RingLoading';
import { ICON_SIZE } from '@/const/iconSize';
import { TopicMigrationIndicator } from '@/features/AgentTransferMigration';
import { useHasDraft } from '@/features/ChatInput/draftStorage';
import FlowWaiting from '@/features/GroupFlow/FlowWaiting';
import NavItem from '@/features/NavPanel/components/NavItem';
import TopicCreatorAvatar, { useTopicCreator } from '@/features/TopicCreatorAvatar';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import ThreadList from '../../TopicListContent/ThreadList';
import Actions from './Actions';
import Editing from './Editing';
import { useTopicItemDropdownMenu } from './useDropdownMenu';
import { useTopicClick } from './useTopicClick';

const styles = stylex.create({
  neonDotWrapper: {
    position: 'absolute',
    inset: '0',
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '18px',
    height: '18px',
  },
  dotContainer: {
    willChange: 'width',
    position: 'relative',
    width: '18px',
    height: '18px',
    marginInlineStart: '-6px',
    transition: `width 0.2s ${cssVar.motionEaseOut}`,
  },
  neonDot: {
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorInfo,
    backgroundImage: 'none',
    boxShadow: `0 0 3px ${cssVar.colorInfo},
      0 0 6px ${cssVar.colorInfo}`,
  },
});

interface TopicItemProps {
  active?: boolean;
  fav?: boolean;
  id?: string;
  status?: ChatTopicStatus | null;
  threadId?: string;
  title: string;
  /** Creator of the topic; drives the workspace creator avatar. */
  userId?: string;
}

const TopicItem = memo<TopicItemProps>(({ id, title, fav, active, threadId, status, userId }) => {
  const { t } = useTranslation('topic');
  const { isDarkMode } = useTheme();
  // Same live-running ring as the agent sidebar topic rows (see List/Item there).
  const loadingRingColor = isDarkMode
    ? cssVar.colorWarningBorder
    : `color-mix(in srgb, ${cssVar.colorWarning} 45%, transparent)`;
  const activeGroupId = useAgentGroupStore((s) => s.activeGroupId);
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  // A workspace-private group is a purely personal conversation space even
  // inside a workspace — its topics all belong to the viewer, so the creator
  // avatar carries no information there. Only workspace-shared (`public`)
  // groups get the avatar treatment.
  const isSharedGroup = useAgentGroupStore((s) =>
    s.activeGroupId ? s.groupMap[s.activeGroupId]?.visibility === 'public' : false,
  );
  // Creator of the topic — resolves only inside an active workspace; drives
  // the identity-first icon layout below.
  const author = useTopicCreator(isSharedGroup ? userId : undefined);

  // Construct href for cmd+click support
  const href = useMemo(() => {
    if (!activeGroupId || !id) return undefined;
    return buildWorkspaceAwarePath(GROUP_CHAT_TOPIC_URL(activeGroupId, id), activeWorkspaceSlug);
  }, [activeGroupId, activeWorkspaceSlug, id]);

  const [editing, isLoading] = useChatStore((s) => [
    id ? s.topicRenamingId === id : false,
    id ? operationSelectors.isTopicVisiblyRunning(id)(s) : false,
  ]);

  const isUnreadCompleted = useChatStore(
    id ? operationSelectors.isTopicUnreadCompleted(id) : () => false,
  );

  const toggleEditing = useCallback(
    (visible?: boolean) => {
      useChatStore.setState({ topicRenamingId: visible && id ? id : '' });
    },
    [id],
  );

  const handleClick = useTopicClick({ editing, id });

  const dropdownMenu = useTopicItemDropdownMenu({
    id,
    status,
    title,
    toggleEditing,
  });

  const isCompleted = status === 'completed';
  const isFailed = status === 'failed';
  const isRunning = status === 'running';
  const isWaitingForHuman = status === 'waitingForHuman';

  const hasUnread = id && isUnreadCompleted;
  const infoColor = cssVar.colorInfo;
  const unreadNode = (
    <span
      className={stylex.props(styles.dotContainer).className}
      style={{ width: hasUnread ? 18 : 0 }}
    >
      <AnimatePresence mode="popLayout">
        {hasUnread && (
          <m.div
            {...stylex.props(styles.neonDotWrapper)}
            initial={{ scale: 0, opacity: 0 }}
            animate={{
              scale: 1,
              opacity: 1,
            }}
            exit={{
              scale: 0,
              opacity: 0,
            }}
          >
            <m.span
              {...stylex.props(styles.neonDot)}
              initial={false}
              animate={{
                scale: [1, 1.3, 1],
                opacity: [1, 0.9, 1],
                boxShadow: [
                  `0 0 3px ${infoColor}, 0 0 6px ${infoColor}`,
                  `0 0 5px ${infoColor}, 0 0 8px color-mix(in srgb, ${infoColor} 60%, transparent)`,
                  `0 0 3px ${infoColor}, 0 0 6px ${infoColor}`,
                ],
              }}
              transition={{
                duration: 1.2,
                repeat: Infinity,
                ease: 'easeInOut',
              }}
            />
          </m.div>
        )}
      </AnimatePresence>
    </span>
  );

  // Surface a WeChat-style red "[Draft]" hint when this topic holds unsent
  // input. Group drafts live in localStorage keyed by messageMapKey under the
  // group scope; the default topic (no id) maps to the new-topic draft.
  const draftKey = useMemo(
    () =>
      activeGroupId
        ? messageMapKey({ agentId: '', groupId: activeGroupId, scope: 'group', topicId: id })
        : undefined,
    [activeGroupId, id],
  );
  const hasDraft = useHasDraft(draftKey);
  const draftPrefix = hasDraft ? (
    <Text fontSize={12} style={{ color: cssVar.colorError, flex: 'none' }}>
      {t('draft')}
    </Text>
  ) : undefined;

  // For default topic (no id)
  if (!id) {
    return (
      <NavItem
        active={active}
        slots={{ titlePrefix: draftPrefix }}
        titleColor={cssVar.colorText}
        icon={
          isLoading ? (
            <RingLoadingIcon
              ringColor={loadingRingColor}
              size={ICON_SIZE.sm}
              style={{ color: cssVar.colorWarning }}
            />
          ) : (
            <Icon color={cssVar.colorTextDescription} icon={MessageSquareDashed} size={'small'} />
          )
        }
        title={
          <Flexbox horizontal align={'center'} flex={1} gap={6}>
            {t('defaultTitle')}
            <Tag
              size={'small'}
              style={{
                color: cssVar.colorTextDescription,
                fontSize: 10,
              }}
            >
              {t('temp')}
            </Tag>
          </Flexbox>
        }
        onClick={() => void handleClick()}
      />
    );
  }

  // Execution / attention state. In workspace mode this moves to the row's
  // trailing side so the leading slot can carry the creator identity.
  const renderStatusIcon = (flowWaiting?: 'approval' | 'hold') => {
    if (
      isWaitingForHuman ||
      flowWaiting === 'approval' ||
      (flowWaiting && !isLoading && !isRunning && !isCompleted)
    ) {
      const visual = TOPIC_STATUS_VISUALS.waitingForHuman;
      return <Icon icon={visual.icon} size={'small'} style={{ color: visual.color }} />;
    }
    if (isLoading || isRunning) {
      return (
        <RingLoadingIcon
          ringColor={loadingRingColor}
          size={ICON_SIZE.sm}
          style={{ color: cssVar.colorWarning }}
        />
      );
    }
    if (isFailed) {
      const visual = TOPIC_STATUS_VISUALS.failed;
      return (
        <Tooltip title={t('failedStatusTip')}>
          <Icon icon={visual.icon} size={'small'} style={{ color: visual.color }} />
        </Tooltip>
      );
    }
    if (isCompleted) {
      const visual = TOPIC_STATUS_VISUALS.completed;
      return <Icon icon={visual.icon} size={'small'} style={{ color: visual.color }} />;
    }
    return null;
  };

  const renderIcon = (flowWaiting?: 'approval' | 'hold') => {
    const statusIcon = renderStatusIcon(flowWaiting);
    // Workspace mode: the creator's round avatar is the primary visual; the
    // row's own status icon shrinks into a bottom-right corner badge. Personal
    // mode keeps the original status-first layout.
    if (author) return <TopicCreatorAvatar corner={statusIcon} userId={userId} />;
    return (
      statusIcon ?? (
        <Icon icon={HashIcon} size={'small'} style={{ color: cssVar.colorTextDescription }} />
      )
    );
  };

  return (
    <Flexbox style={{ position: 'relative' }}>
      <NavItem
        titleMarquee
        actions={<Actions dropdownMenu={dropdownMenu} />}
        active={active && !threadId}
        contextMenuItems={dropdownMenu}
        disabled={editing}
        // A conversation whose history is still being migrated/copied stays
        // listed (hiding it would read as data loss) and shows a spinner;
        // opening it jumps it to the front of the backfill queue.
        extra={<TopicMigrationIndicator groupId={activeGroupId} topicId={id} />}
        href={!editing ? href : undefined}
        title={title === '...' ? <DotsLoading gap={3} size={4} /> : title}
        titleColor={cssVar.colorText}
        icon={
          activeGroupId ? (
            <FlowWaiting groupId={activeGroupId} topicId={id}>
              {renderIcon}
            </FlowWaiting>
          ) : (
            renderIcon()
          )
        }
        slots={{
          iconPostfix: unreadNode,
          titlePrefix: draftPrefix,
        }}
        onClick={() => void handleClick()}
      />
      <Editing id={id} title={title} toggleEditing={toggleEditing} />
      {active && (
        <Suspense
          fallback={
            <Flexbox gap={8} paddingBlock={8} paddingInline={24} width={'100%'}>
              <Skeleton height={18} width={'100%'} />
              <Skeleton height={18} width={'100%'} />
            </Flexbox>
          }
        >
          <ThreadList />
        </Suspense>
      )}
    </Flexbox>
  );
});

export default TopicItem;
