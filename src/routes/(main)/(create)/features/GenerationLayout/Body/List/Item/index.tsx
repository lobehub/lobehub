'use client';

import { confirmModal, Icon, toast, Tooltip } from '@lobehub/ui';
import { type DropdownItem } from '@lobehub/ui';
import { EyeOffIcon, Trash, UsersIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { useResourceManageable } from '@/hooks/useResourceManageable';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { type ImageGenerationTopic } from '@/types/generation';
import { isForbiddenError } from '@/utils/forbiddenError';

import { useGenerationTopicContext } from '../StoreContext';
import GridItem from './GridItem';
import ListItem from './ListItem';

interface TopicItemProps {
  showMoreInfo?: boolean;
  style?: CSSProperties;
  topic: ImageGenerationTopic;
}

const TopicItem = memo<TopicItemProps>(({ topic, showMoreInfo, style }) => {
  const { useStore, namespace } = useGenerationTopicContext();
  const { t } = useTranslation([namespace, 'common']);

  const activeWorkspaceId = useActiveWorkspaceId();
  const [isUpdating, setIsUpdating] = useState(false);
  const isLoading = useStore((s) => s.loadingGenerationTopicIds.includes(topic.id));
  const removeGenerationTopic = useStore((s) => s.removeGenerationTopic);
  const setGenerationTopicVisibility = useStore((s) => s.setGenerationTopicVisibility);
  const switchGenerationTopic = useStore((s) => s.switchGenerationTopic);
  // Subscribe to this row's own selected flag, not the raw active id: a topic
  // switch must re-render only the previous and the next row. Re-rendering every
  // row re-registers every grid tooltip with the shared TooltipGroup, which is
  // O(N²) work while a tooltip is open (#24074).
  const isActive = useStore((s) => s.activeGenerationTopicId === topic.id);
  const currentUserId = useUserStore(userProfileSelectors.userId);

  // Only the topic's creator sees visibility controls. Backend enforces the same
  // rule via `user_id = ?` guards on `setVisibility`; surfacing the menu entry
  // to non-owners just so the toast can reject it is a footgun — the entry
  // itself is the wrong affordance on someone else's row.
  const isOwnTopic = Boolean(currentUserId && topic.creator?.id === currentUserId);
  const canPublish = Boolean(activeWorkspaceId && isOwnTopic && topic.visibility === 'private');
  const canMakePrivate = Boolean(activeWorkspaceId && isOwnTopic && topic.visibility === 'public');

  // Row-level ownership: only the creator or a workspace owner may delete a
  // shared generation topic — mirrors the server-side enforcement.
  const canManage = useResourceManageable(topic.creator?.id);

  const notifyDeleteError = (error: unknown) => {
    console.error('Delete topic failed:', error);
    toast.error(
      isForbiddenError(error)
        ? t('manageOnlyCreator', { ns: 'common' })
        : t('operationFailed', { ns: 'common' }),
    );
  };

  const flipVisibility = async (next: 'private' | 'public') => {
    try {
      await setGenerationTopicVisibility(topic.id, next);
      toast.success(
        next === 'private'
          ? t('makePrivate.success', { ns: 'common' })
          : t('resources.publishToWorkspace.success', { ns: 'chat' }),
      );
    } catch (error) {
      console.error('Failed to change topic visibility:', error);
      toast.error(
        next === 'private'
          ? t('makePrivate.error', { ns: 'common' })
          : t('resources.publishToWorkspace.error', { ns: 'chat' }),
      );
    }
  };

  const handleClick = () => {
    switchGenerationTopic(topic.id);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();

    if (!canManage) {
      toast.warning(t('manageOnlyCreator', { ns: 'common' }));
      return;
    }

    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('topic.deleteConfirmDesc'),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: async () => {
        setIsUpdating(true);
        try {
          await removeGenerationTopic(topic.id);
        } catch (error) {
          notifyDeleteError(error);
        }
        setIsUpdating(false);
      },
      title: t('topic.deleteConfirm'),
    });
  };

  // Built when the context menu opens, not on every row render.
  const getMenuItems = (): DropdownItem[] => [
    ...(canPublish
      ? [
          {
            icon: <Icon icon={UsersIcon} />,
            key: 'publishToWorkspace',
            label: t('resources.publishToWorkspace.menu', { ns: 'chat' }),
            onClick: () => {
              confirmModal({
                cancelText: t('cancel', { ns: 'common' }),
                content: <VisibilityConfirmContent variant="publish" />,
                okText: t('continue', { ns: 'common' }),
                title: t('resources.publishToWorkspace.menu', { ns: 'chat' }),
                onOk: () => flipVisibility('public'),
              });
            },
          },
          { type: 'divider' as const },
        ]
      : []),
    ...(canMakePrivate
      ? [
          {
            icon: <Icon icon={EyeOffIcon} />,
            key: 'makePrivate',
            label: t('makePrivate', { ns: 'common' }),
            onClick: () => {
              confirmModal({
                cancelText: t('cancel', { ns: 'common' }),
                content: <VisibilityConfirmContent variant="makePrivate" />,
                okButtonProps: { danger: true },
                okText: t('continue', { ns: 'common' }),
                title: t('makePrivate.confirm.title', { ns: 'common' }),
                onOk: () => flipVisibility('private'),
              });
            },
          },
          { type: 'divider' as const },
        ]
      : []),
    {
      danger: true,
      disabled: !canManage,
      icon: <Icon icon={Trash} />,
      key: 'delete',
      label: canManage ? (
        t('delete', { ns: 'common' })
      ) : (
        <Tooltip title={t('manageOnlyCreator', { ns: 'common' })}>
          <span>{t('delete', { ns: 'common' })}</span>
        </Tooltip>
      ),
      onClick: () => {
        if (!canManage) return;
        confirmModal({
          cancelText: t('cancel', { ns: 'common' }),
          content: t('topic.deleteConfirmDesc'),
          okButtonProps: { danger: true },
          okText: t('delete', { ns: 'common' }),
          onOk: async () => {
            try {
              await removeGenerationTopic(topic.id);
            } catch (error) {
              notifyDeleteError(error);
            }
          },
          title: t('topic.deleteConfirm'),
        });
      },
    },
  ];

  const RenderItem = showMoreInfo ? ListItem : GridItem;

  return (
    <RenderItem
      contextMenuItems={getMenuItems}
      isActive={isActive}
      isLoading={isLoading}
      isUpdating={isUpdating}
      style={style}
      topic={topic}
      onClick={handleClick}
      onDelete={handleDelete}
    />
  );
});

TopicItem.displayName = 'TopicItem';

export default TopicItem;
