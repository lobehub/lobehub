import type { SFSymbol } from '@lobechat/electron-client-ipc';
import {
  type ActionIconGroupEvent,
  type ActionIconGroupItemType,
  type DropdownItem,
} from '@lobehub/ui';
import { copyToClipboard, toast } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { Braces, Hash, Wrench } from 'lucide-react';
import { type MouseEvent, type ReactNode } from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { MSG_CONTENT_CLASSNAME } from '@/features/Conversation/ChatItem/components/MessageContent';
import { resolveHeteroErroredStepId } from '@/features/Conversation/Error/heterogeneous';
import { useLoopBinding } from '@/hooks/useLoopBinding';
import { usePermission } from '@/hooks/usePermission';
import { showContextMenu } from '@/libs/contextMenu';
import type { NativeContextMenuItem } from '@/libs/contextMenu/types';
import { useChatStore } from '@/store/chat';
import { useSessionStore } from '@/store/session';
import { sessionSelectors } from '@/store/session/selectors';

import { openShareMessageModal } from '../components/ShareMessageModal';
import { resolveOperationId } from '../Messages/components/MessageActionBar/actions/copyOperationId';
import { idGroupIndex } from '../Messages/components/MessageActionBar/idGroup';
import { cardActionCopyText } from '../Messages/User/cardAction';
import {
  contextSelectors,
  createStore,
  dataSelectors,
  messageStateSelectors,
  useConversationStore,
  useConversationStoreApi,
} from '../store';
import { useChatListActionsBar } from './useChatListActionsBar';
import { useConversationResourceAccess } from './useConversationResourceAccess';

interface ActionMenuItem extends ActionIconGroupItemType {
  children?: { key: string; label: ReactNode }[];
  disable?: boolean;
  popupClassName?: string;
  sfSymbol?: SFSymbol;
}

type MenuItem = ActionMenuItem | { type: 'divider' };
type ContextMenuEvent = ActionIconGroupEvent & { selectedText?: string };

interface UseChatItemContextMenuProps {
  /** The conversation is read-only here: the menu keeps Copy alone. */
  disableEditing?: boolean;
  editing?: boolean;
  id: string;
  inPortalThread: boolean;
  topic?: string | null;
}

export const useChatItemContextMenu = ({
  disableEditing,
  editing,
  id,
  inPortalThread,
  topic,
}: UseChatItemContextMenuProps) => {
  const { t } = useTranslation(['common', 'chat']);
  const { allowed: canCreateContent } = usePermission('create_content');
  const { allowed: canEditContent } = usePermission('edit_own_content');
  // Mutating menu entries need the workspace-role capability AND use-level
  // General access on this conversation's agent/group (view-only = read-only).
  const { canUseResource } = useConversationResourceAccess();
  const canCreate = canCreateContent && canUseResource && !disableEditing;
  const canEdit = canEditContent && canUseResource && !disableEditing;

  const selectedTextRef = useRef<string | undefined>(undefined);

  const storeApi = useConversationStoreApi();
  const forkTopic = useChatStore((s) => s.forkTopic);
  const go = useLoopBinding(useConversationStore(contextSelectors.agentId), topic);

  const [role, error, isCollapsed, hasThread, isRegenerating] = useConversationStore((s) => {
    const item = dataSelectors.getDisplayMessageById(id)(s);
    return [
      item?.role,
      item?.error,
      messageStateSelectors.isMessageCollapsed(id)(s),
      messageStateSelectors.hasThreadBySourceMsgId(id)(s),
      messageStateSelectors.isMessageRegenerating(id)(s),
    ];
  }, isEqual);

  const isThreadMode = useConversationStore(messageStateSelectors.isThreadMode);
  const isGroupSession = useSessionStore(sessionSelectors.isCurrentSessionGroupSession);
  const actionsBar = useChatListActionsBar({ hasThread, isRegenerating });
  const inThread = isThreadMode || inPortalThread;

  const [
    toggleMessageEditing,
    deleteMessage,
    regenerateUserMessage,
    regenerateAssistantMessage,
    translateMessage,
    delAndRegenerateMessage,
    copyMessage,
    openThreadCreator,
    resendThreadMessage,
    delAndResendThreadMessage,
    toggleMessageCollapsed,
    deleteAssistantMessage,
  ] = useConversationStore((s) => [
    s.toggleMessageEditing,
    s.deleteMessage,
    s.regenerateUserMessage,
    s.regenerateAssistantMessage,
    s.translateMessage,
    s.delAndRegenerateMessage,
    s.copyMessage,
    s.openThreadCreator,
    s.resendThreadMessage,
    s.delAndResendThreadMessage,
    s.toggleMessageCollapsed,
    s.deleteAssistantMessage,
  ]);

  const getMessage = useCallback(
    () => dataSelectors.getDisplayMessageById(id)(storeApi.getState()),
    [id, storeApi],
  );

  const menuItems = useMemo<MenuItem[]>(() => {
    if (!role) return [];

    const {
      branching,
      collapse,
      copy,
      del,
      delAndRegenerate,
      divider,
      edit,
      expand,
      fork,
      regenerate,
      share,
      translate,
    } = actionsBar;

    const withPermission = (items: MenuItem[]) =>
      !canEdit
        ? items.filter((item) => 'key' in item && item.key === 'copy')
        : items.map((item) => {
            if ('type' in item && item.type === 'divider') return item;
            if (['edit', 'del'].includes(String(item.key))) return { ...item, disabled: !canEdit };
            if (
              ['branching', 'delAndRegenerate', 'fork', 'regenerate', 'translate'].includes(
                String(item.key),
              )
            ) {
              return { ...item, disabled: !canCreate };
            }
            return item;
          });

    if (role === 'assistant') {
      if (error) {
        return withPermission(
          [edit, copy, divider, del, divider, regenerate].filter(Boolean) as MenuItem[],
        );
      }

      const collapseAction = isCollapsed ? expand : collapse;
      const list: MenuItem[] = [edit, copy, collapseAction];

      if (!inThread && !isGroupSession) list.push(fork, branching);

      list.push(divider, translate, divider, share, divider, regenerate, delAndRegenerate, del);

      return withPermission(list.filter(Boolean) as MenuItem[]);
    }

    if (role === 'assistantGroup') {
      if (error) {
        return withPermission(
          [edit, copy, divider, del, divider, regenerate].filter(Boolean) as MenuItem[],
        );
      }

      const collapseAction = isCollapsed ? expand : collapse;
      const list: MenuItem[] = [
        edit,
        copy,
        collapseAction,
        divider,
        share,
        divider,
        regenerate,
        del,
      ];

      return withPermission(list.filter(Boolean) as MenuItem[]);
    }

    if (role === 'user') {
      const list: MenuItem[] = [edit, copy];

      if (!inThread) list.push(branching);

      list.push(divider, translate, divider, regenerate, del);

      return withPermission(list.filter(Boolean) as MenuItem[]);
    }

    return [];
  }, [actionsBar, canCreate, canEdit, error, inThread, isCollapsed, isGroupSession, role]);

  const handleShare = useCallback(() => {
    const item = getMessage();
    // The menu offers Share on single replies and on multi-step replies
    // (`assistantGroup`); both open the same modal as the hover action bar.
    if (!item || (item.role !== 'assistant' && item.role !== 'assistantGroup')) return;

    openShareMessageModal(item, () => {
      const state = storeApi.getState();
      return createStore({
        context: state.context,
        hooks: state.hooks,
        skipFetch: state.skipFetch,
      });
    });
  }, [getMessage, storeApi]);

  const handleAction = useCallback(
    async (action: ContextMenuEvent) => {
      const item = getMessage();
      if (!item) return;

      switch (action.key) {
        case 'edit': {
          if (!canEdit) break;
          toggleMessageEditing(id, true);
          break;
        }
        case 'copy': {
          await copyMessage(
            id,
            item.role === 'user' ? cardActionCopyText(item.content) : item.content,
          );
          toast.success(t('copySuccess'));
          break;
        }
        case 'expand':
        case 'collapse': {
          if (!canEdit) break;
          toggleMessageCollapsed(id);
          break;
        }
        case 'fork': {
          if (!canCreate) break;
          if (!topic) {
            toast.warning(t('forkRequiresSavedTopic'));
            break;
          }
          // One row of a Go turn can also hold the steps after a steer.
          const anchorId = go ? dataSelectors.rowForkAnchor(id)(storeApi.getState()) : id;
          if (anchorId) await forkTopic(anchorId);
          break;
        }
        case 'branching': {
          if (!canCreate) break;
          if (!topic) {
            toast.warning(t('branchingRequiresSavedTopic'));
            break;
          }
          openThreadCreator(id);
          break;
        }
        case 'del': {
          if (!canEdit) break;
          // Mirrors the action bar's `del`: on a heterogeneous run that only
          // failed on its tail step, drop that step instead of the whole run.
          const erroredStepId = resolveHeteroErroredStepId(item);
          if (erroredStepId) deleteAssistantMessage(erroredStepId);
          else deleteMessage(id);
          break;
        }
        case 'regenerate': {
          if (!canCreate) break;
          if (inPortalThread) {
            resendThreadMessage(id);
          } else if (role === 'assistant') {
            regenerateAssistantMessage(id);
          } else {
            regenerateUserMessage(id);
          }

          if (item.error) deleteMessage(id);
          break;
        }
        case 'delAndRegenerate': {
          if (!canCreate) break;
          if (inPortalThread) {
            delAndResendThreadMessage(id);
          } else {
            delAndRegenerateMessage(id);
          }
          break;
        }
        case 'share': {
          if (!canEdit) break;
          handleShare();
          break;
        }
      }

      if (action.keyPath?.[0] === 'translate') {
        if (!canCreate) return;
        const lang = action.keyPath.at(-1);
        if (lang) translateMessage(id, lang);
      }
    },
    [
      copyMessage,
      canCreate,
      canEdit,
      deleteAssistantMessage,
      deleteMessage,
      delAndRegenerateMessage,
      delAndResendThreadMessage,
      forkTopic,
      getMessage,
      handleShare,
      id,
      inPortalThread,
      openThreadCreator,
      regenerateAssistantMessage,
      regenerateUserMessage,
      resendThreadMessage,
      role,
      go,
      storeApi,
      t,
      toggleMessageCollapsed,
      toggleMessageEditing,
      topic,
      translateMessage,
    ],
  );

  const handleMenuClick = useCallback(
    (info: ActionIconGroupEvent) => {
      handleAction({
        ...info,
        selectedText: selectedTextRef.current,
      } as ContextMenuEvent);
    },
    [handleAction],
  );

  const contextMenuItems = useMemo<DropdownItem[]>(() => {
    if (!menuItems) return [];
    return menuItems.filter(Boolean).map((item) => {
      if ('type' in item && item.type === 'divider') return { type: 'divider' as const };

      const actionItem = item as ActionMenuItem;
      const children = actionItem.children?.map((child) => ({
        key: child.key,
        label: child.label,
        onClick: handleMenuClick,
      }));
      const disabled =
        actionItem.disabled ??
        (typeof actionItem.disable === 'boolean' ? actionItem.disable : undefined);

      return {
        children,
        danger: actionItem.danger,
        disabled,
        icon: actionItem.icon,
        key: actionItem.key,
        label: actionItem.label,
        onClick: children ? undefined : handleMenuClick,
        sfSymbol: actionItem.sfSymbol,
      } satisfies NativeContextMenuItem;
    });
  }, [handleMenuClick, menuItems]);

  /**
   * The ids entry of the message, placed and nested by the same rules as the
   * action bar's (`withIdGroup`). Built when the menu opens, so rows do not each
   * subscribe to the operation map.
   */
  const addIdItems = useCallback(
    (items: DropdownItem[]): DropdownItem[] => {
      const { actionsBar, context } = storeApi.getState();
      const config = role === 'user' ? actionsBar?.user : actionsBar?.assistant;
      const isReadOnlyRecord = config?.bar?.length === 0 && config.menu?.length === 0;
      // A share visitor reads someone else's conversation: its ids are not theirs.
      if (!role || isReadOnlyRecord || context.topicShareId) return items;

      const tail = dataSelectors.getRowTail(id)(storeApi.getState());
      const operationId = resolveOperationId(tail, id)(useChatStore.getState());
      const copyId = async (value: string) => {
        await copyToClipboard(value);
        toast.success(t('copySuccess'));
      };

      const ids: DropdownItem[] = [
        {
          icon: Braces,
          key: 'copyMessageId',
          label: t('messageAction.copyMessageId', { ns: 'chat' }),
          onClick: () => copyId(tail.messageId),
        },
      ];
      if (role !== 'user')
        ids.push({
          disabled: !operationId,
          icon: Hash,
          key: 'copyOperationId',
          label: t('messageAction.copyOperationId', { ns: 'chat' }),
          onClick: () => operationId && copyId(operationId),
        });

      const group: DropdownItem[] =
        tail.failed || tail.endsWithTool
          ? ids
          : [
              {
                children: ids,
                icon: Wrench,
                key: 'advanced',
                label: t('messageAction.advanced', { ns: 'chat' }),
              },
            ];
      const index = idGroupIndex(
        items.map((item) =>
          item && 'type' in item && item.type === 'divider'
            ? 'divider'
            : String(item && 'key' in item ? item.key : ''),
        ),
      );

      return [...items.slice(0, index), { type: 'divider' }, ...group, ...items.slice(index)];
    },
    [id, role, storeApi, t],
  );

  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (editing) {
        return;
      }

      const origin = event.target as Element;
      // An error card can hold a form (an API key to fill in): keep paste there.
      if (origin.closest('input, textarea, [contenteditable="true"]')) return;

      const target = origin.closest(`.${MSG_CONTENT_CLASSNAME}`);
      if (!target || contextMenuItems.length === 0) return;

      const selection = window.getSelection();
      const selectedText = selection?.toString().trim() || '';
      selectedTextRef.current = selectedText;

      // If there's selected text outside of current ChatItem, use native context menu
      if (selectedText && selection?.anchorNode) {
        const isSelectionInCurrentItem = target.contains(selection.anchorNode);

        if (isSelectionInCurrentItem) {
          return;
        }
      }

      event.preventDefault();
      event.stopPropagation();

      showContextMenu(addIdItems(contextMenuItems));
    },
    [addIdItems, contextMenuItems, editing],
  );

  return {
    handleContextMenu,
  };
};
