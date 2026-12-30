import {
  DropdownMenuItem,
  DropdownMenuItemContent,
  DropdownMenuItemIcon,
  DropdownMenuItemLabel,
  Icon,
  type ItemType,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { LibraryBig } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import FileIcon from '@/components/FileIcon';
import RepoIcon from '@/components/LibIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import { useAgentId } from '../../hooks/useAgentId';
import CheckboxItem from '../components/CheckboxWithLoading';

// Cap so the widest library/file row (icon + label + checkbox + paddings) stays within the
// submenu's 320px footer-driven width, keeping it level with the skill submenu instead of
// growing past it.
const labelMaxWidth = 'min(210px, 45vw)';

const styles = stylex.create({
  // The footer slot only drops its own inset when its direct child is a menuitem, so
  // render the entry as a real menu item: it then shares the rows' padding, radius,
  // hover state and icon column instead of approximating them with negative margins.
  // The fixed width (320px minus the popup's 4px side padding) anchors the submenu at
  // 320px, level with the skill submenu.
  footerItem: {
    width: 'calc(320px - 2 * var(--lobe-menu-popup-padding, 4px))',
  },
});

export interface KnowledgeControls {
  enabledCount: number;
  footer: ReactNode;
  items: ItemType[];
}

export const useControls = ({
  openAttachKnowledgeModal,
}: {
  openAttachKnowledgeModal: () => void;
}) => {
  const { t } = useTranslation('chat');
  const agentId = useAgentId();

  const files = useAgentStore((s) => agentByIdSelectors.getAgentFilesById(agentId)(s), isEqual);
  const knowledgeBases = useAgentStore(
    (s) => agentByIdSelectors.getAgentKnowledgeBasesById(agentId)(s),
    isEqual,
  );

  const [toggleFile, toggleKnowledgeBase] = useAgentStore((s) => [
    s.toggleFile,
    s.toggleKnowledgeBase,
  ]);
  const enabledCount =
    files.filter((item) => item.enabled).length +
    knowledgeBases.filter((item) => item.enabled).length;

  const libraryItems = knowledgeBases.map((item) => ({
    icon: <RepoIcon />,
    key: item.id,
    label: (
      <CheckboxItem
        checked={item.enabled}
        hasPadding={false}
        id={item.id}
        label={item.name}
        labelMaxWidth={labelMaxWidth}
        onUpdate={async (id, enabled) => {
          await toggleKnowledgeBase(id, enabled);
        }}
      />
    ),
  }));

  const fileItems = files.map((item) => ({
    icon: <FileIcon fileName={item.name} fileType={item.type} size={ICON_SIZE.xl} />,
    key: item.id,
    label: (
      <CheckboxItem
        checked={item.enabled}
        hasPadding={false}
        id={item.id}
        label={item.name}
        labelMaxWidth={labelMaxWidth}
        onUpdate={async (id, enabled) => {
          await toggleFile(id, enabled);
        }}
      />
    ),
  }));

  // Flat list (no "Libraries" / "Files" group headers): libraries first, then files.
  const relatedGroups: ItemType[] = [
    ...libraryItems,
    ...(libraryItems.length > 0 && fileItems.length > 0 ? [{ type: 'divider' as const }] : []),
    ...fileItems,
  ];

  // The footer is the only entry into the full library / file picker, so it stays
  // rendered when nothing is attached yet — otherwise the submenu shows "no related
  // files or libraries" with no way to attach the first one.
  const footer = (
    <DropdownMenuItem
      className={stylex.props(styles.footerItem).className}
      onClick={openAttachKnowledgeModal}
    >
      <DropdownMenuItemContent>
        <DropdownMenuItemIcon>
          <Icon icon={LibraryBig} />
        </DropdownMenuItemIcon>
        <DropdownMenuItemLabel>
          {relatedGroups.length > 0
            ? t('knowledgeBase.viewMore')
            : t('knowledgeBase.related.browse')}
        </DropdownMenuItemLabel>
      </DropdownMenuItemContent>
    </DropdownMenuItem>
  );

  return { enabledCount, footer, items: relatedGroups } satisfies KnowledgeControls;
};
