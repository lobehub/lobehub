import { buildAgentDocumentUrl } from '@lobechat/builtin-tool-agent-documents';
import { isDesktop } from '@lobechat/const';
import { HotkeyEnum } from '@lobechat/const/hotkeys';
import { useEditor } from '@lobehub/editor/react';
import type { DropdownItem } from '@lobehub/ui';
import { confirmModal, cssVar, Hotkey, Icon, toast, useResponsive } from '@lobehub/ui';
import { Download, Link2, Maximize2, SearchIcon, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { buildDocumentRulesPath } from '@/features/AgentDocumentRules/navigation';
import { formatPageEditorInfoTime } from '@/features/PageEditor/formatPageEditorInfoTime';
import { useIsHtmlPage } from '@/features/PageEditor/HtmlPageBody';
import { useOpenPageFind } from '@/features/PageEditor/PageFind/context';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { agentDocumentService } from '@/services/agentDocument';
import { useDocumentStore } from '@/store/document';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useUserStore } from '@/store/user';
import { settingsSelectors } from '@/store/user/selectors';
import { exportHtmlDocument } from '@/utils/exportTextFile';
import { isMobileSurface } from '@/utils/mobileSurface';

interface UseMenuParams {
  agentDocumentId?: string;
  agentId: string;
  documentId: string;
  fileBacked?: boolean;
  onDeleted: () => void;
  title?: string;
  updatedAt?: Date | string | null;
}

/**
 * Action menu for the standalone agent-document page — mirrors the Pages
 * document menu (full-width toggle, copy link, export, delete, info) but acts on
 * the agent-document service.
 */
export const useMenu = ({
  agentDocumentId,
  agentId,
  documentId,
  fileBacked,
  onDeleted,
  title,
  updatedAt,
}: UseMenuParams): { menuItems: DropdownItem[] } => {
  const { i18n, t } = useTranslation(['file', 'common', 'chat', 'setting']);

  const { lg = true } = useResponsive();
  const editor = useEditor();
  const appOrigin = useAppOrigin();
  const navigate = useWorkspaceAwareNavigate();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const dateLocale = i18n.resolvedLanguage || i18n.language;

  // An HTML page has no Markdown to export: it downloads as the page itself.
  const isHtmlPage = useIsHtmlPage(documentId);
  const htmlContent = useDocumentStore((s) =>
    isHtmlPage ? s.documentDetailMap[documentId]?.document?.content : undefined,
  );

  const [wideScreen, toggleWideScreen] = useGlobalStore((s) => [
    systemStatusSelectors.wideScreen(s),
    s.toggleWideScreen,
  ]);
  const findHotkey = useUserStore(settingsSelectors.getHotkeyById(HotkeyEnum.FindInTopic));
  const openPageFind = useOpenPageFind();
  const mobile = isMobileSurface();

  const menuItems = useMemo<DropdownItem[]>(() => {
    const handleCopyLink = async () => {
      const url = buildAgentDocumentUrl(appOrigin, agentId, documentId, {
        workspaceSlug: activeWorkspaceSlug,
      });
      if (!url) return;
      await navigator.clipboard.writeText(url);
      toast.success(t('agentDocument.linkCopied', { ns: 'chat' }));
    };

    const handleExportMarkdown = async () => {
      if (!editor) return;
      const markdown = (editor.getDocument('markdown') as unknown as string) || '';
      const fileName = `${title || 'Untitled'}.md`;
      try {
        if (isDesktop) {
          const { desktopExportService } = await import('@/services/electron/desktopExportService');
          await desktopExportService.exportMarkdown({ content: markdown, fileName });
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
      } catch {
        toast.error(t('pageEditor.exportError'));
      }
    };

    const handleExportHtml = async () => {
      try {
        const result = await exportHtmlDocument(htmlContent ?? '', title);
        if (result === 'downloaded') toast.success(t('pageEditor.exportSuccess'));
      } catch {
        toast.error(t('pageEditor.exportError'));
      }
    };

    const handleDelete = () => {
      if (!agentDocumentId) return;
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t('workingPanel.resources.deleteConfirm', { ns: 'chat' }),
        okButtonProps: { danger: true },
        okText: t('delete', { ns: 'common' }),
        onOk: async () => {
          try {
            await agentDocumentService.removeDocument({
              agentId,
              documentId,
              id: agentDocumentId,
              // Documents nested under it go with it, as a folder's contents do.
              withChildren: true,
            });
            toast.success(t('workingPanel.resources.deleteSuccess', { ns: 'chat' }));
            onDeleted();
          } catch (error) {
            toast.error(
              error instanceof Error
                ? error.message
                : t('workingPanel.resources.deleteError', { ns: 'chat' }),
            );
          }
        },
        title: t('workingPanel.resources.deleteTitle', { ns: 'chat' }),
      });
    };

    const items: DropdownItem[] = [
      ...(lg
        ? [
            {
              checked: wideScreen,
              icon: <Icon icon={Maximize2} />,
              key: 'full-width',
              label: t('viewMode.fullWidth', { ns: 'chat' }),
              onCheckedChange: toggleWideScreen,
              type: 'switch' as const,
            },
            { type: 'divider' as const },
          ]
        : []),
      ...(!isHtmlPage && !fileBacked && openPageFind
        ? [
            {
              extra:
                !mobile && findHotkey ? (
                  <Hotkey keys={findHotkey} variant={'borderless'} />
                ) : undefined,
              icon: <Icon icon={SearchIcon} />,
              key: 'find',
              label: t('pageEditor.menu.find'),
              onClick: openPageFind,
            } as DropdownItem,
          ]
        : []),
      {
        icon: <Icon icon={Link2} />,
        key: 'copy-link',
        label: t('pageEditor.menu.copyLink'),
        onClick: handleCopyLink,
      },
      {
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
      {
        disabled: !agentDocumentId,
        icon: <Icon icon={SlidersHorizontal} />,
        key: 'document-rules',
        label: t('settingAgent.documentRules.title', { ns: 'setting' }),
        onClick: () => navigate(buildDocumentRulesPath(agentId, title)),
      },
      {
        danger: true,
        disabled: !agentDocumentId,
        icon: <Icon icon={Trash2} />,
        key: 'delete',
        label: t('delete', { ns: 'common' }),
        onClick: handleDelete,
      },
    ];

    if (updatedAt) {
      items.push(
        { type: 'divider' as const },
        {
          disabled: true,
          key: 'doc-info',
          label: (
            <span style={{ color: cssVar.colorTextTertiary, fontSize: 12, lineHeight: 1.6 }}>
              {t('pageEditor.editedAt', {
                time: formatPageEditorInfoTime(updatedAt, dateLocale),
              })}
            </span>
          ),
        },
      );
    }

    return fileBacked
      ? items.filter((item) => item?.key !== 'export' && item?.key !== 'full-width')
      : items;
  }, [
    activeWorkspaceSlug,
    agentDocumentId,
    agentId,
    appOrigin,
    documentId,
    editor,
    fileBacked,
    findHotkey,
    htmlContent,
    isHtmlPage,
    lg,
    dateLocale,
    mobile,
    navigate,
    onDeleted,
    openPageFind,
    t,
    title,
    toggleWideScreen,
    updatedAt,
    wideScreen,
  ]);

  return { menuItems };
};
