'use client';

import { agentDisplayName } from '@lobechat/types';
import { ActionIcon, cssVar, DropdownMenu, Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { MoreHorizontal } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ShareButton from '@/business/client/features/PageShare/ShareButton';
import { AutoSaveHint } from '@/features/EditorCanvas';
import NavHeader from '@/features/NavHeader';
import StartEditingButton from '@/features/PageEditor/StartEditingButton';
import ToggleRightPanelButton from '@/features/RightPanel/ToggleRightPanelButton';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { oneLineEllipsis } from '@/styles';
import { useHeaderActionSize } from '@/styles/density';

import { useMenu } from './useMenu';

interface HeaderProps {
  agentDocumentId?: string;
  agentId: string;
  documentId: string;
  /** Hide editor-only actions for original uploaded files. */
  fileBacked?: boolean;
  itemError?: unknown;
  onBack: () => void;
  onDeleted: () => void;
  /** Set while the document is open for reading and can be edited. */
  onStartEditing?: () => void;
  onToggleTopicPanel?: () => void;
  /** Open for reading: there is no save to report. */
  reading?: boolean;
  /** Edited as code: it is always full width and has no Markdown to export. */
  sourceFile?: boolean;
  title?: string;
  /** Topic panel visibility; omit while the page has no topic panel. */
  topicPanelExpand?: boolean;
  updatedAt?: Date | string | null;
}

const Header = memo<HeaderProps>(
  ({
    agentId,
    agentDocumentId,
    documentId,
    fileBacked,
    itemError,
    onBack,
    onDeleted,
    onStartEditing,
    title,
    topicPanelExpand,
    onToggleTopicPanel,
    reading,
    sourceFile,
    updatedAt,
  }) => {
    const { t } = useTranslation(['file', 'chat']);
    const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
    const headerActionSmallSize = useHeaderActionSize(true);
    const showTitleError = !!itemError && !title;
    const resolvedTitle = showTitleError
      ? t('workingPanel.resources.error', { ns: 'chat' })
      : title || t('pageEditor.titlePlaceholder');
    const { menuItems } = useMenu({
      agentDocumentId,
      agentId,
      documentId,
      onDeleted,
      fileBacked: fileBacked || sourceFile,
      title,
      updatedAt,
    });

    return (
      <NavHeader
        left={
          <Flexbox horizontal align={'center'} gap={4} style={{ minWidth: 0 }}>
            {/* Breadcrumb: agent → document. The agent label returns to chat. */}
            <Flexbox
              horizontal
              align={'center'}
              style={{ cursor: 'pointer', flexShrink: 0 }}
              onClick={onBack}
            >
              <Text style={{ color: cssVar.colorTextSecondary }}>
                {agentDisplayName(meta, t('untitledAgent', { ns: 'chat' }))}
              </Text>
            </Flexbox>
            <Text style={{ color: cssVar.colorTextQuaternary, flexShrink: 0 }}>/</Text>
            <Text
              className={stylex.props(oneLineEllipsis).className}
              style={{ color: showTitleError ? cssVar.colorError : undefined, minWidth: 0 }}
              weight={500}
            >
              {resolvedTitle}
            </Text>
            <DropdownMenu
              iconSpaceMode={'group'}
              items={menuItems}
              placement={'bottomLeft'}
              popupProps={{ style: { minWidth: 200 } }}
            >
              <ActionIcon icon={MoreHorizontal} size={headerActionSmallSize} />
            </DropdownMenu>
          </Flexbox>
        }
        right={
          <Flexbox horizontal align={'center'} gap={4}>
            {documentId && !fileBacked && !reading && <AutoSaveHint documentId={documentId} />}
            {onStartEditing && <StartEditingButton onClick={onStartEditing} />}
            {documentId && !fileBacked && <ShareButton documentId={documentId} />}
            {topicPanelExpand !== undefined && (
              <ToggleRightPanelButton
                hideWhenExpanded
                expand={topicPanelExpand}
                onToggle={onToggleTopicPanel}
              />
            )}
          </Flexbox>
        }
      />
    );
  },
);

Header.displayName = 'AgentDocumentPageHeader';

export default Header;
