'use client';

import { cssVar, ScrollShadow, Segmented } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { DRIVE_UNLINKED_PATH, driveCategoryPath } from '@/features/ResourceHome/paths';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { FilesTabs } from '@/types/files';

import { useOrphanedFiles } from '../../UnlinkedFiles/useOrphanedFiles';

const UNLINKED_TAB = 'unlinked';
const UNLINKED_PATH_PATTERN = new RegExp(`${DRIVE_UNLINKED_PATH}/?$`);

/** File types the drive filters by; `Files` (the misc raw-data bucket) sits last. */
const DRIVE_CATEGORIES = [
  FilesTabs.All,
  FilesTabs.Documents,
  FilesTabs.Images,
  FilesTabs.Videos,
  FilesTabs.Audios,
  FilesTabs.Files,
] as const;

/**
 * The drive's file-type switch. It lives in the content header rather than the
 * sidebar so the sidebar keeps only the four Docs sections.
 *
 * A last "Unlinked" tab appears only while the caller has unlinked files (or is
 * on that view): files whose owner is gone, listed nowhere else, that still
 * count toward storage. Most accounts never see it.
 */
const DriveCategoryTabs = memo(() => {
  const { t } = useTranslation('file');
  const [category, setMode] = useResourceManagerStore((s) => [s.category, s.setMode]);
  const navigate = useWorkspaceAwareNavigate();
  const location = useActiveLocation();
  const onUnlinked = UNLINKED_PATH_PATTERN.test(location.pathname);
  const { data: orphans } = useOrphanedFiles();
  const unlinkedCount = orphans?.items.length ?? 0;
  const showUnlinked = onUnlinked || unlinkedCount > 0;

  const options = useMemo(
    () => [
      ...DRIVE_CATEGORIES.map((value) => ({
        label: value === FilesTabs.All ? t('docs.drive.all') : t(`tab.${value}`),
        value: value as string,
      })),
      ...(showUnlinked
        ? [
            {
              label:
                unlinkedCount > 0
                  ? `${t('docs.drive.unlinked')} · ${unlinkedCount}`
                  : t('docs.drive.unlinked'),
              value: UNLINKED_TAB,
            },
          ]
        : []),
    ],
    [showUnlinked, unlinkedCount, t],
  );

  return (
    // Scrolls inside its own box: at any width it used to run under the header's actions.
    <ScrollShadow hideScrollBar orientation={'horizontal'} size={8} style={{ minWidth: 0 }}>
      <Segmented
        options={options}
        value={onUnlinked ? UNLINKED_TAB : category}
        styles={{
          indicator: { borderRadius: `calc(${cssVar.borderRadius} - 2px)` },
          item: { borderRadius: `calc(${cssVar.borderRadius} - 2px)` },
          root: { borderRadius: cssVar.borderRadius, flex: 'none', width: 'max-content' },
        }}
        size={'small'}
        // Same corner as the cards in the explorer and detail panel, not a pill;
        // the selected item sits inside the 2px inset, so its corner is 2px smaller.
        onChange={(value) => {
          setMode('explorer');
          navigate(
            value === UNLINKED_TAB ? DRIVE_UNLINKED_PATH : driveCategoryPath(value as FilesTabs),
            { replace: true },
          );
        }}
      />
    </ScrollShadow>
  );
});

DriveCategoryTabs.displayName = 'DriveCategoryTabs';

export default DriveCategoryTabs;
