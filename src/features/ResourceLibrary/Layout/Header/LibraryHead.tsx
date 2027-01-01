'use client';

import type { DropdownItem } from '@lobehub/ui';
import {
  ActionIcon,
  Block,
  Center,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the drop-zone inversion recolors every descendant (avatar, status icon, Text, ActionIcon internals)
  createStaticStyles,
  DropdownMenu,
  Skeleton,
  stopPropagation,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronsUpDownIcon } from 'lucide-react';
import type { DragEvent } from 'react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import BusinessKnowledgeBaseImportAction from '@/business/client/BusinessKnowledgeBaseImportAction';
import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AgentAvatar from '@/components/AgentAvatar';
import LibraryStatusIcon from '@/components/LibIcon/StatusIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { useDragActive } from '@/features/ResourceManager/DndContextWrapper';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { sx } from '@/styles/sx';

import type { LibraryMenuEntry } from './libraryMenuItems';
import { buildLibraryMenuItems } from './libraryMenuItems';

const styles = stylex.create({
  dropZoneActive: {
    color: `${cssVar.colorBgElevated} !important`,
    backgroundColor: `${cssVar.colorText} !important`,
  },
  menuIcon: {
    color: cssVar.colorTextTertiary,
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  dropZoneActive: css`
    * {
      color: ${cssVar.colorBgElevated} !important;
    }
  `,
}));

/**
 * Quickly switch between libraries
 */
const Head = memo<{ id: string }>(({ id }) => {
  const { t } = useTranslation('common');
  const navigate = useWorkspaceAwareNavigate();
  const activeWorkspaceId = useActiveWorkspaceId();
  const name = useKnowledgeBaseStore(knowledgeBaseSelectors.getKnowledgeBaseNameById(id));
  const agent = useKnowledgeBaseStore(
    (s) => knowledgeBaseSelectors.getKnowledgeBaseById(id)(s)?.agent,
  );
  const [setMode, setLibraryId] = useResourceManagerStore((s) => [s.setMode, s.setLibraryId]);
  const isDragActive = useDragActive();
  const [isDropZoneActive, setIsDropZoneActive] = useState(false);

  const useFetchKnowledgeBaseList = useKnowledgeBaseStore((s) => s.useFetchKnowledgeBaseList);
  // Fetch orchestration only; the rows are read from the replica view below.
  useFetchKnowledgeBaseList();
  const libraries = useKnowledgeBaseStore(knowledgeBaseSelectors.getKnowledgeBaseList());
  const activeLibrary = libraries?.find((library) => library.id === id) as
    (NonNullable<typeof libraries>[number] & { memberRestricted?: boolean }) | undefined;

  const handleClick = useCallback(() => {
    navigate(`/resource/library/${id}`);
    setMode('explorer');
  }, [id, navigate, setMode]);

  const handleLibrarySwitch = useCallback(
    (libraryId: string) => {
      setLibraryId(libraryId);
      setMode('explorer');
      // Use setTimeout to ensure navigate is called in the next event loop
      setTimeout(() => {
        navigate(`/resource/library/${libraryId}`);
      }, 0);
    },
    [navigate, setLibraryId, setMode],
  );

  // Native HTML5 drag-and-drop handlers for root directory drop
  const handleDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!isDragActive) return;
      e.preventDefault();
      e.stopPropagation();
      setIsDropZoneActive(true);
    },
    [isDragActive],
  );

  const handleDragLeave = useCallback(() => {
    setIsDropZoneActive(false);
  }, []);

  const handleDrop = useCallback(() => {
    setIsDropZoneActive(false);
  }, []);

  const menuItems = useMemo<DropdownItem[]>(() => {
    if (!libraries) return [];

    const entries = libraries.map((library): LibraryMenuEntry => ({
      item: {
        icon: (
          <Center
            className={stylex.props(styles.menuIcon).className}
            style={{ minWidth: 16 }}
            width={16}
          >
            <LibraryStatusIcon
              size={ICON_SIZE.sm}
              visibility={library.visibility}
              memberRestricted={
                (library as typeof library & { memberRestricted?: boolean }).memberRestricted
              }
            />
          </Center>
        ),
        key: library.id,
        label: library.name,
        onClick: () => handleLibrarySwitch(library.id),
        style: library.id === id ? { backgroundColor: 'var(--lobe-control-item-bg-active)' } : {},
      },
      visibility: library.visibility,
    }));

    return buildLibraryMenuItems(entries, Boolean(activeWorkspaceId), {
      private: t('navPanel.privateAgents'),
      workspace: t('navPanel.publicAgents'),
    });
  }, [activeWorkspaceId, libraries, handleLibrarySwitch, id, t]);

  return (
    <Block
      clickable
      horizontal
      align={'center'}
      data-drop-target-id="root"
      data-is-folder="true"
      data-root-drop="true"
      gap={8}
      padding={2}
      variant={'borderless'}
      {...sx(
        isDropZoneActive && styles.dropZoneActive,
        isDropZoneActive && fallback.dropZoneActive,
        { minWidth: 32, overflow: 'hidden' },
      )}
      onClick={handleClick}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <Center style={{ minWidth: 32 }} width={32}>
        {agent ? (
          <AgentAvatar
            agentId={agent.agentId}
            avatar={agent.avatar}
            background={agent.backgroundColor ?? undefined}
            name={name}
            size={24}
          />
        ) : (
          <LibraryStatusIcon
            memberRestricted={activeLibrary?.memberRestricted}
            size={ICON_SIZE.lg}
            visibility={activeLibrary?.visibility}
          />
        )}
      </Center>
      {!name ? (
        <Skeleton.Text width={80} />
      ) : (
        <DropdownMenu items={menuItems} placement="bottomRight">
          <Center
            horizontal
            gap={4}
            style={{ cursor: 'pointer', flex: 1, overflow: 'hidden' }}
            onClick={stopPropagation}
          >
            <Text ellipsis style={{ flex: 1 }} weight={500}>
              {name}
            </Text>
            <ActionIcon
              icon={ChevronsUpDownIcon}
              style={{ width: 24 }}
              size={{
                blockSize: 28,
                size: 16,
              }}
            />
          </Center>
        </DropdownMenu>
      )}
      <BusinessKnowledgeBaseImportAction knowledgeBaseId={id} />
    </Block>
  );
});

Head.displayName = 'Head';

export default Head;
