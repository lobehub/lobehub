'use client';

import { ActionIcon, Avatar, DropdownMenu, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowLeftIcon,
  GlobeIcon,
  MessageSquareTextIcon,
  MoreHorizontal,
  SparklesIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ShareButton from '@/business/client/features/PageShare/ShareButton';
import { AutoSaveHint } from '@/features/EditorCanvas';
import { FavoriteButton } from '@/features/Favorites';
import NavHeader from '@/features/NavHeader';
import ToggleRightPanelButton from '@/features/RightPanel/ToggleRightPanelButton';
import { usePermission } from '@/hooks/usePermission';
import { useHeaderActionSize } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useDocumentComments } from '../DocumentComments/context';
import EditingIndicator from '../EditingIndicator';
import { useIsHtmlPage } from '../HtmlPageBody';
import { usePageAgentPanelControl } from '../RightPanel/OverrideContext';
import StartEditingButton from '../StartEditingButton';
import { selectors, usePageEditorStore } from '../store';
import Breadcrumb from './Breadcrumb';
import PresenceStack from './PresenceStack';
import SizeUsage from './SizeUsage';
import { useMenu } from './useMenu';

const styles = stylex.create({
  panelSwitch: {
    padding: '2px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
});

const Header = memo(() => {
  const headerActionSize = useHeaderActionSize(true);
  const mobile = isMobileSurface();
  const { t } = useTranslation('file');
  const [documentId, emoji, title, parentId, onBack] = usePageEditorStore((s) => [
    s.documentId,
    s.emoji,
    s.title,
    s.parentId,
    s.onBack,
  ]);
  const [reading, onStartEditing] = usePageEditorStore((s) => [s.reading, s.onStartEditing]);
  const rightPanelMode = usePageEditorStore(selectors.rightPanelMode);
  // The room's own status (EditingIndicator) says the page is offline or connecting;
  // "Latest version loaded" beside it would say the opposite.
  const roomNotSynced = usePageEditorStore(selectors.roomNotSynced);
  const isHtmlPage = useIsHtmlPage(documentId);
  const { allowed: hasEditPermission } = usePermission('edit_own_content');
  const { expand: showPageAgentPanel, toggle: togglePageAgentPanel } = usePageAgentPanelControl();
  const { menuItems } = useMenu();
  // Mirror the gate inside PageEditor/RightPanel: copilot is a document-editing
  // surface, so viewers can't open it; History is read-only and stays available
  // to everyone. Without this guard the button toggles the store, then disappears
  // via `hideWhenExpanded` while the panel refuses to open — a no-op control.
  // Mobile mounts no right panel, so there is nothing for the toggle to open.
  const canExpandRightPanel = !mobile && (hasEditPermission || rightPanelMode === 'history');
  // Comments exist only for workspace documents with a comments panel to show
  // them in; the provider is absent otherwise.
  const comments = useDocumentComments();
  const [isCommentsPanelOpen, setCommentsPanelOpen] = usePageEditorStore((s) => [
    s.commentsPanelOpen,
    s.setCommentsPanelOpen,
  ]);

  return (
    <NavHeader
      // A page with its own back leads to its list; mobile drops the shell's
      // history back so there is one.
      showTogglePanelButton={!(mobile && onBack)}
      left={
        <>
          {onBack && <ActionIcon icon={ArrowLeftIcon} size={headerActionSize} onClick={onBack} />}
          {/* Breadcrumb - show when page has a parent folder */}
          {parentId && <Breadcrumb />}
          {/* Show icon and title only when there's no parent folder */}
          {!parentId && (
            <>
              {/* Icon */}
              {emoji && <Avatar avatar={emoji} shape={'square'} size={28} />}
              {/* Title */}
              <Text ellipsis style={{ marginLeft: 4 }} weight={500}>
                {title || t('pageEditor.titlePlaceholder')}
              </Text>
            </>
          )}
          {documentId && (
            <FavoriteButton
              icon={emoji ?? null}
              path={`/page/${documentId}`}
              // An untitled page is loaded too; only `undefined` means still loading.
              snapshotReady={title !== undefined}
              targetId={documentId}
              title={title || t('pageEditor.titlePlaceholder')}
              type={'page'}
            />
          )}
          {/* An artifact's body is never edited here, so a save status would only
              ever read "latest version"; name what the page is instead. */}
          {isHtmlPage ? (
            <Tag icon={<Icon icon={GlobeIcon} />} style={{ marginLeft: 6 }}>
              {t('pageEditor.artifactTag')}
            </Tag>
          ) : (
            // A phone header has room for the title and the actions, not the
            // save status.
            !mobile &&
            !roomNotSynced &&
            !reading &&
            documentId && <AutoSaveHint documentId={documentId} style={{ marginLeft: 6 }} />
          )}
          {!isHtmlPage && !mobile && documentId && <SizeUsage documentId={documentId} />}
        </>
      }
      right={
        <>
          <EditingIndicator />
          {!mobile && <PresenceStack />}
          {reading && !isHtmlPage && onStartEditing && (
            <StartEditingButton onClick={onStartEditing} />
          )}
          {documentId && <ShareButton documentId={documentId} />}
          {/* Three-dot menu */}
          <DropdownMenu
            iconSpaceMode="group"
            items={menuItems}
            placement="bottomRight"
            popupProps={{
              style: {
                minWidth: 200,
              },
            }}
          >
            <ActionIcon icon={MoreHorizontal} size={headerActionSize} />
          </DropdownMenu>
          {(comments?.panelAvailable || canExpandRightPanel) && (
            // The framed segment control only earns its frame with two
            // segments; a lone toggle (a personal page has no comments, a
            // viewer has no copilot) stays a plain icon.
            <Flexbox
              horizontal
              gap={2}
              className={
                stylex.props(
                  comments?.panelAvailable && canExpandRightPanel ? styles.panelSwitch : undefined,
                ).className
              }
            >
              {comments?.panelAvailable && (
                <ActionIcon
                  active={isCommentsPanelOpen}
                  icon={MessageSquareTextIcon}
                  size={headerActionSize}
                  title={t('pageEditor.comments.toggle')}
                  onClick={() => setCommentsPanelOpen(!isCommentsPanelOpen)}
                />
              )}
              {canExpandRightPanel && (
                <ToggleRightPanelButton
                  showActive
                  expand={showPageAgentPanel}
                  icon={SparklesIcon}
                  title={t('pageEditor.copilot.toggle')}
                  onToggle={() => togglePageAgentPanel()}
                />
              )}
            </Flexbox>
          )}
        </>
      }
    />
  );
});

export default Header;
