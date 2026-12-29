import { isDesktop } from '@lobechat/const';
import { HotkeyEnum } from '@lobechat/const/hotkeys';
import type { DropdownItem } from '@lobehub/ui';
import { confirmModal, cssVar, Hotkey, Icon, toast, useResponsive } from '@lobehub/ui';
import { useUnmountedRef } from 'ahooks';
import {
  Clock3Icon,
  CopyPlus,
  Download,
  EyeOffIcon,
  Link2,
  Maximize2,
  SearchIcon,
  Trash2,
  UsersIcon,
} from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useAuthorInfo } from '@/business/client/hooks/useAuthorInfo';
import { useDocumentTransferMenuItem } from '@/business/client/hooks/useDocumentTransferMenuItem';
import { useFavoriteMenuItem } from '@/features/Favorites';
import { libraryItemPath } from '@/features/ResourceManager/utils/resourcePath';
import { useResourcePermission } from '@/features/ResourcePermission/useResourcePermission';
import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { isDocumentCountLimitError } from '@/services/document/countLimit';
import { useDocumentStore } from '@/store/document';
import { editorSelectors } from '@/store/document/slices/editor';
import { useFileStore } from '@/store/file';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { pageActions, pageSelectors, usePageStore } from '@/store/page';
import { useUserStore } from '@/store/user';
import { settingsSelectors, userProfileSelectors } from '@/store/user/selectors';
import { exportHtmlDocument } from '@/utils/exportTextFile';
import { isMobileSurface } from '@/utils/mobileSurface';

import { formatPageEditorInfoTime } from '../formatPageEditorInfoTime';
import { useIsHtmlPage } from '../HtmlPageBody';
import { useOpenPageFind } from '../PageFind/context';
import { usePageEditorStore, useStoreApi } from '../store';

/**
 * Action menu for the page editor.
 */
interface UseMenuOptions {
  onCopyLink?: () => void;
  onDeleted?: () => void;
  onOpenFind?: () => void;
  onOpenHistory?: () => void;
}

export const useMenu = (options: UseMenuOptions = {}): { menuItems: any[] } => {
  const { onCopyLink, onDeleted, onOpenFind, onOpenHistory } = options;
  const { i18n, t } = useTranslation(['file', 'common', 'chat', 'setting']);

  const storeApi = useStoreApi();
  const unmounted = useUnmountedRef();
  const { lg = true } = useResponsive();
  const dateLocale = i18n.resolvedLanguage || i18n.language;

  const [documentId, pageTitle, pageEmoji] = usePageEditorStore((s) => [
    s.documentId,
    s.title,
    s.emoji,
  ]);
  const favoriteMenuItem = useFavoriteMenuItem(
    documentId
      ? {
          icon: pageEmoji ?? null,
          // The canonical link: this menu also opens in the document modal,
          // which leaves the location on whatever page is underneath.
          path: `/page/${documentId}`,
          targetId: documentId,
          snapshotReady: pageTitle !== undefined,
          title: pageTitle || t('pageEditor.titlePlaceholder'),
          type: 'page',
        }
      : undefined,
  );
  // An HTML page has no rich-text body: it exports as HTML and has no editor history.
  const isHtmlPage = useIsHtmlPage(documentId);
  const { allowed: canCreatePage } = usePermission('create_content');
  const { allowed: canEditPage } = usePermission('edit_own_content');

  // Get lastUpdatedTime from DocumentStore (live save status within the session)
  const editorUpdatedTime = useDocumentStore((s) =>
    documentId ? editorSelectors.lastUpdatedTime(documentId)(s) : null,
  );

  const pageDocument = usePageStore(pageSelectors.getDocumentById(documentId));
  const authorName = useAuthorInfo(pageDocument?.userId)?.fullName;
  const lastUpdatedTime =
    editorUpdatedTime ??
    (pageDocument?.updatedAt ? new Date(pageDocument.updatedAt).toISOString() : null);

  const duplicateDocument = useFileStore((s) => s.duplicateDocument);
  const setRightPanelMode = usePageEditorStore((s) => s.setRightPanelMode);
  const activeWorkspaceId = useActiveWorkspaceId();
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const findHotkey = useUserStore(settingsSelectors.getHotkeyById(HotkeyEnum.FindInTopic));
  const contextOpenFind = useOpenPageFind();
  const openFind = onOpenFind ?? contextOpenFind;
  const mobile = isMobileSurface();
  // Visibility toggles are creator-only — the backend rejects non-owner writes,
  // but the menu entry itself is the wrong affordance on someone else's page.
  const isOwnPage = Boolean(currentUserId && pageDocument?.userId === currentUserId);
  const transferMenuItems = useDocumentTransferMenuItem(documentId, {
    defaultTargetVisibility: pageDocument?.visibility === 'public' ? 'public' : 'private',
    preferCurrentWorkspace: Boolean(activeWorkspaceId && isOwnPage && canEditPage),
    transferLabel: t('pageEditor.menu.move'),
  }) as DropdownItem[] | null;

  // Set when the page is open from the library overlay; the metadata stamp
  // covers the same page reached from the Pages route.
  const openedFromLibraryId = usePageEditorStore((s) => s.knowledgeBaseId);
  const isInLibrary = Boolean(openedFromLibraryId || pageDocument?.metadata?.knowledgeBaseId);

  const canPublish = Boolean(
    activeWorkspaceId && isOwnPage && pageDocument?.visibility === 'private' && canEditPage,
  );
  const canMakePrivate = Boolean(
    activeWorkspaceId && isOwnPage && pageDocument?.visibility === 'public' && canEditPage,
  );
  // Member Permissions moved to its own page (same shape as Agent's). Private
  // pages are included — the creator configures what members get the moment
  // the page is published; the server stores the level ahead of publishing.
  const wsNavigate = useWorkspaceAwareNavigate();
  const { data: pagePermission } = useResourcePermission(
    'document',
    activeWorkspaceId ? documentId : undefined,
  );
  const memberPermissionMenuItem: DropdownItem | null = useMemo(
    () =>
      activeWorkspaceId && pagePermission?.canManage && documentId
        ? {
            icon: <Icon icon={UsersIcon} />,
            key: 'member-permissions',
            label: t('permission.page.entry', { ns: 'setting' }),
            onClick: () => {
              wsNavigate(`/page/${documentId}/permission`);
            },
          }
        : null,
    [activeWorkspaceId, pagePermission?.canManage, documentId, t, wsNavigate],
  );

  const [togglePageAgentPanel, wideScreen, toggleWideScreen] = useGlobalStore((s) => [
    s.togglePageAgentPanel,
    systemStatusSelectors.wideScreen(s),
    s.toggleWideScreen,
  ]);

  // Wide screen mode only makes sense when screen is large enough
  const showViewModeSwitch = lg;

  const handleDuplicate = useCallback(async () => {
    if (!canCreatePage) return;
    if (!documentId) return;
    try {
      const copy = await duplicateDocument(documentId, openedFromLibraryId);
      toast.success(t('pageEditor.copyCreated'));
      // Don't pull the user back into a page they left during the request.
      const current = storeApi.getState();
      if (
        openedFromLibraryId &&
        !unmounted.current &&
        current.documentId === documentId &&
        current.knowledgeBaseId === openedFromLibraryId
      ) {
        wsNavigate(libraryItemPath(openedFromLibraryId, copy.id));
      }
    } catch (error) {
      console.error('Failed to duplicate page:', error);
      if (!isDocumentCountLimitError(error)) {
        toast.error(t('pageEditor.duplicateError'));
      }
    }
  }, [
    canCreatePage,
    documentId,
    duplicateDocument,
    openedFromLibraryId,
    storeApi,
    t,
    unmounted,
    wsNavigate,
  ]);

  const handlePublish = useCallback(() => {
    if (!canPublish || !documentId) return;
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: <VisibilityConfirmContent variant="publish" />,
      okText: t('continue', { ns: 'common' }),
      onOk: async () => {
        try {
          await pageActions.publishPageToWorkspace(documentId);
          toast.success(t('pageList.publishSuccess'));
        } catch (error) {
          console.error('Failed to publish page:', error);
          toast.error(t('pageList.publishError'));
        }
      },
      title: t('pageList.publishConfirm.title'),
    });
  }, [canPublish, documentId, t]);

  const handleMakePrivate = useCallback(() => {
    if (!canMakePrivate || !documentId) return;
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: <VisibilityConfirmContent inLibrary={isInLibrary} variant="makePrivate" />,
      okButtonProps: { danger: true },
      okText: t('continue', { ns: 'common' }),
      onOk: async () => {
        try {
          await pageActions.setPageVisibility(documentId, 'private');
          toast.success(t('makePrivate.success', { ns: 'common' }));
        } catch (error) {
          console.error('Failed to make page private:', error);
          toast.error(t('makePrivate.error', { ns: 'common' }));
        }
      },
      title: t('makePrivate.confirm.title', { ns: 'common' }),
    });
  }, [canMakePrivate, documentId, isInLibrary, t]);

  // The default action opens the editor's side panel, which a phone never mounts.
  const showHistory = !isHtmlPage && (Boolean(onOpenHistory) || !isMobileSurface());

  const handleExportMarkdown = useCallback(async () => {
    const state = storeApi.getState();
    const { editor, title } = state;

    if (!editor) return;

    try {
      const markdown = (editor.getDocument('markdown') as unknown as string) || '';
      const fileName = `${title || 'Untitled'}.md`;

      if (isDesktop) {
        const { desktopExportService } = await import('@/services/electron/desktopExportService');
        await desktopExportService.exportMarkdown({
          content: markdown,
          fileName,
        });
      } else {
        const blob = new Blob([markdown], { type: 'text/markdown' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.append(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast.success(t('pageEditor.exportSuccess'));
      }
    } catch (error) {
      console.error('Failed to export markdown:', error);
      toast.error(t('pageEditor.exportError'));
    }
  }, [storeApi, t]);

  const htmlContent = useDocumentStore((s) =>
    isHtmlPage && documentId ? s.documentDetailMap[documentId]?.document?.content : undefined,
  );
  const handleExportHtml = useCallback(async () => {
    try {
      const result = await exportHtmlDocument(htmlContent ?? '', storeApi.getState().title);
      if (result === 'downloaded') toast.success(t('pageEditor.exportSuccess'));
    } catch (error) {
      console.error('Failed to export HTML:', error);
      toast.error(t('pageEditor.exportError'));
    }
  }, [htmlContent, storeApi, t]);

  const menuItems = useMemo<DropdownItem[]>(() => {
    const items: DropdownItem[] = [
      ...(showViewModeSwitch
        ? [
            {
              checked: wideScreen,
              icon: <Icon icon={Maximize2} />,
              key: 'full-width',
              label: t('viewMode.fullWidth', { ns: 'chat' }),
              onCheckedChange: toggleWideScreen,
              type: 'switch' as const,
            },
            {
              type: 'divider' as const,
            },
          ]
        : []),
      ...(memberPermissionMenuItem || canMakePrivate
        ? [
            ...(memberPermissionMenuItem ? [memberPermissionMenuItem] : []),
            ...(canMakePrivate
              ? [
                  {
                    icon: <Icon icon={EyeOffIcon} />,
                    key: 'make-private',
                    label: t('makePrivate', { ns: 'common' }),
                    onClick: handleMakePrivate,
                  } as DropdownItem,
                ]
              : []),
            { type: 'divider' as const },
          ]
        : []),
      ...(favoriteMenuItem ? [favoriteMenuItem] : []),
      ...(!isHtmlPage && openFind
        ? [
            {
              extra:
                !mobile && findHotkey ? (
                  <Hotkey keys={findHotkey} variant={'borderless'} />
                ) : undefined,
              icon: <Icon icon={SearchIcon} />,
              key: 'find',
              label: t('pageEditor.menu.find'),
              onClick: openFind,
            } as DropdownItem,
          ]
        : []),
      {
        disabled: !canCreatePage,
        icon: <Icon icon={CopyPlus} />,
        key: 'duplicate',
        label: t('pageList.duplicate'),
        onClick: handleDuplicate,
      },
      {
        icon: <Icon icon={Link2} />,
        key: 'copy-link',
        label: t('pageEditor.menu.copyLink'),
        onClick: () => {
          if (onCopyLink) {
            onCopyLink();
            return;
          }
          const state = storeApi.getState();
          state.handleCopyLink(t as any);
        },
      },
      ...(!showHistory
        ? []
        : [
            {
              icon: <Icon icon={Clock3Icon} />,
              key: 'version-history',
              label: t('pageEditor.history.title'),
              onClick: () => {
                setRightPanelMode('history');
                if (onOpenHistory) {
                  onOpenHistory();
                } else {
                  togglePageAgentPanel(true);
                }
              },
            } as DropdownItem,
          ]),
      {
        danger: true,
        disabled: !canEditPage,
        icon: <Icon icon={Trash2} />,
        key: 'delete',
        label: t('delete', { ns: 'common' }),
        onClick: async () => {
          if (!canEditPage) return;
          const state = storeApi.getState();
          await state.handleDelete(t as any, onDeleted ?? state.onDelete);
        },
      },
      {
        type: 'divider' as const,
      },
      ...((transferMenuItems ?? []) as DropdownItem[]),
      ...(canPublish
        ? [
            {
              icon: <Icon icon={UsersIcon} />,
              key: 'publish-to-workspace',
              label: t('pageList.publishToWorkspace'),
              onClick: handlePublish,
            } as DropdownItem,
          ]
        : []),
      {
        // An HTML page has no Markdown to export: it downloads as the page itself.
        children: isHtmlPage
          ? [
              {
                key: 'export-html',
                label: t('pageEditor.menu.export.html'),
                onClick: handleExportHtml,
              },
            ]
          : [
              {
                key: 'export-markdown',
                label: t('pageEditor.menu.export.markdown'),
                onClick: handleExportMarkdown,
              },
            ],
        icon: <Icon icon={Download} />,
        key: 'export',
        label: t('pageEditor.menu.export'),
      },
    ];

    if (lastUpdatedTime || authorName) {
      items.push(
        {
          type: 'divider' as const,
        },
        {
          disabled: true,
          key: 'page-info',
          label: (
            <span style={{ color: cssVar.colorTextTertiary, fontSize: 12, lineHeight: 1.6 }}>
              {authorName && lastUpdatedTime
                ? t('pageEditor.editedAtBy', {
                    name: authorName,
                    time: formatPageEditorInfoTime(lastUpdatedTime, dateLocale),
                  })
                : lastUpdatedTime
                  ? t('pageEditor.editedAt', {
                      time: formatPageEditorInfoTime(lastUpdatedTime, dateLocale),
                    })
                  : t('pageEditor.editedBy', { name: authorName })}
            </span>
          ),
        },
      );
    }
    return items;
  }, [
    favoriteMenuItem,
    findHotkey,
    isHtmlPage,
    lastUpdatedTime,
    mobile,
    openFind,
    authorName,
    canCreatePage,
    canEditPage,
    canMakePrivate,
    storeApi,
    t,
    setRightPanelMode,
    wideScreen,
    dateLocale,
    toggleWideScreen,
    togglePageAgentPanel,
    showHistory,
    showViewModeSwitch,
    canPublish,
    handleDuplicate,
    handleMakePrivate,
    handlePublish,
    handleExportHtml,
    handleExportMarkdown,
    memberPermissionMenuItem,
    transferMenuItems,
    onCopyLink,
    onDeleted,
    onOpenHistory,
  ]);

  return { menuItems };
};
