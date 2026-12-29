'use client';

import {
  Block,
  confirmModal,
  type DropdownItem,
  Flexbox,
  Icon,
  type ModalInstance,
  Text,
  toast,
} from '@lobehub/ui';
import { Clock3Icon, Maximize2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useParams } from 'react-router';

import { useAuthorInfo } from '@/business/client/hooks/useAuthorInfo';
import { DOCUMENT_HISTORY_QUERY_LIST_LIMIT } from '@/const/documentHistory';
import { useAgentContext } from '@/features/Conversation/useAgentContext';
import { openDocumentCompareModal } from '@/features/PageEditor/History/CompareModal';
import { formatHistoryAbsoluteTime } from '@/features/PageEditor/History/formatHistoryDate';
import {
  useTopicActions,
  useTopicInspectItems,
  useTopicMenu,
  useTopicOpenItems,
} from '@/features/TopicMenu';
import type {
  DocumentHistoryListItem,
  DocumentHistorySaveSource,
} from '@/server/routers/lambda/_schema/documentHistory';
import { documentService } from '@/services/document';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useDocumentStore } from '@/store/document';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

interface TopicInfoHeaderProps {
  authorName: string;
  title: string;
  updatedAtLabel?: string;
}

const TopicInfoHeader = ({ authorName, title, updatedAtLabel }: TopicInfoHeaderProps) => (
  <Block
    horizontal
    align={'center'}
    gap={12}
    paddingBlock={8}
    paddingInline={12}
    style={{ minWidth: 240 }}
    variant={'borderless'}
  >
    <Flexbox flex={1} gap={2} style={{ minWidth: 0, overflow: 'hidden' }}>
      <Text ellipsis style={{ lineHeight: 1.4 }} weight={'bold'}>
        {title}
      </Text>
      <Text ellipsis fontSize={12} style={{ lineHeight: 1.4 }} type={'secondary'}>
        {updatedAtLabel ? `${authorName} ${updatedAtLabel}` : authorName}
      </Text>
    </Flexbox>
  </Block>
);

/** The shared topic menu, plus what applies to the conversation while it is open. */
export const useMenu = (): {
  menuHeader?: ReactNode;
  menuItems: () => DropdownItem[];
} => {
  const { t } = useTranslation(['chat', 'topic', 'common', 'file']);

  const { pathname } = useLocation();

  const [wideScreen, toggleWideScreen] = useGlobalStore((s) => [
    systemStatusSelectors.wideScreen(s),
    s.toggleWideScreen,
  ]);

  const { agentId: activeAgentId, threadId, topicId: routeTopicId } = useAgentContext();
  const activeTopic = useChatStore((s) =>
    routeTopicId ? topicSelectors.getTopicById(routeTopicId)(s) : undefined,
  );
  const workingDirectory = useChatStore(topicSelectors.getTopicWorkingDirectory(routeTopicId));
  const { docId } = useParams<{ docId?: string }>();
  const compareInstanceRef = useRef<ModalInstance | null>(null);

  const saveSourceLabels = useMemo<Record<DocumentHistorySaveSource, string>>(
    () => ({
      autosave: t('pageEditor.history.saveSource.autosave', { ns: 'file' }),
      llm_call: t('pageEditor.history.saveSource.llm_call', { ns: 'file' }),
      manual: t('pageEditor.history.saveSource.manual', { ns: 'file' }),
      restore: t('pageEditor.history.saveSource.restore', { ns: 'file' }),
      system: t('pageEditor.history.saveSource.system', { ns: 'file' }),
    }),
    [t],
  );

  const handleRestoreHistory = useCallback(
    async (item: DocumentHistoryListItem, onSuccess?: () => void): Promise<void> => {
      if (!docId || item.isCurrent) return;

      const { editor, markDirty, performSave } = useDocumentStore.getState();
      if (!editor) {
        toast.error(t('pageEditor.history.restoreError', { ns: 'file' }));
        return;
      }

      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t('pageEditor.history.restoreConfirm.content', {
          ns: 'file',
          savedAt: formatHistoryAbsoluteTime(item.savedAt),
        }),
        okText: t('pageEditor.history.restore', { ns: 'file' }),
        onOk: async () => {
          try {
            const result = await documentService.getDocumentHistoryItem(
              { documentId: docId, historyId: item.id },
              `header-actions-history-${docId}`,
            );

            editor.setDocument('json', JSON.stringify(result.editorData), { keepId: true });
            markDirty(docId);
            await performSave(docId, undefined, {
              restoreFromHistoryId: item.id,
              saveSource: 'restore',
            });
            onSuccess?.();
          } catch (error) {
            console.error('[HeaderActions] Failed to restore history item:', error);
            toast.error(t('pageEditor.history.restoreError', { ns: 'file' }));
            throw error;
          }
        },
        title: t('pageEditor.history.restoreConfirm.title', { ns: 'file' }),
      });
    },
    [docId, t],
  );

  const openCompareModal = useCallback(async (): Promise<void> => {
    if (!docId) return;

    try {
      const result = await documentService.listDocumentHistory({
        documentId: docId,
        includeCurrent: true,
        limit: DOCUMENT_HISTORY_QUERY_LIST_LIMIT,
      });
      const items = result.items ?? [];

      if (items.length === 0) {
        toast.info(t('pageEditor.history.empty', { ns: 'file' }));
        return;
      }

      const initialHistoryId = items.find((item) => !item.isCurrent)?.id ?? items[0].id;

      compareInstanceRef.current?.destroy();
      const instance = openDocumentCompareModal({
        documentId: docId,
        initialHistoryId,
        items,
        onRestore: (item) => {
          void handleRestoreHistory(item, () => instance.close());
        },
        saveSourceLabels,
      });
      compareInstanceRef.current = instance;
    } catch (error) {
      console.error('[HeaderActions] Failed to open document compare modal:', error);
      toast.error(t('pageEditor.history.compareError', { ns: 'file' }));
    }
  }, [docId, handleRestoreHistory, saveSourceLabels, t]);

  const authorInfo = useAuthorInfo(activeTopic?.userId);

  const topicId = activeTopic?.id;
  const topicTitle = activeTopic?.title ?? '';
  const isCompleted = activeTopic?.status === 'completed';
  const isHeterogeneous = useAgentStore(
    (s) =>
      !!activeAgentId &&
      !!agentSelectors.getAgentConfigById(activeAgentId)(s)?.agencyConfig?.heterogeneousProvider,
  );

  const actions = useTopicActions({
    agentId: activeAgentId,
    id: topicId,
    isCompleted,
    title: topicTitle,
  });
  const { newWindow } = useTopicOpenItems({ agentId: activeAgentId, id: topicId });
  const inspectItems = useTopicInspectItems({
    agentId: activeAgentId,
    id: topicId,
    isHeterogeneous,
    threadId: threadId ?? undefined,
  });

  const menuHeader = useMemo<ReactNode | undefined>(() => {
    if (!authorInfo?.fullName || !topicId) return undefined;

    const updatedAt = activeTopic?.updatedAt;
    const formattedDate = updatedAt
      ? new Date(updatedAt).toLocaleString(undefined, {
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })
      : '';
    const updatedAtLabel = formattedDate
      ? t('info.updatedAt', { ns: 'topic', time: formattedDate })
      : undefined;

    return (
      <TopicInfoHeader
        authorName={authorInfo.fullName}
        title={t('info.title', { ns: 'topic' })}
        updatedAtLabel={updatedAtLabel}
      />
    );
  }, [activeTopic?.updatedAt, authorInfo?.fullName, topicId, t]);

  const placeItems = useCallback(
    (): DropdownItem[] => [
      ...(pathname.startsWith('/popup') ? [] : newWindow),
      ...(docId
        ? [
            {
              icon: <Icon icon={Clock3Icon} />,
              key: 'open-document-compare',
              label: t('pageEditor.history.compareTitle', { ns: 'file' }),
              onClick: () => {
                void openCompareModal();
              },
            },
          ]
        : []),
      {
        checked: wideScreen,
        icon: <Icon icon={Maximize2} />,
        key: 'full-width',
        label: t('viewMode.fullWidth'),
        onCheckedChange: toggleWideScreen,
        type: 'switch',
      },
      ...inspectItems,
    ],
    [docId, inspectItems, newWindow, openCompareModal, pathname, t, toggleWideScreen, wideScreen],
  );

  const menuItems = useTopicMenu({
    actions,
    agentId: activeAgentId,
    id: topicId,
    isCompleted,
    isPinned: !!activeTopic?.favorite,
    placeItems,
    threadId,
    title: topicTitle,
    workingDirectory,
  });

  return { menuHeader, menuItems };
};
