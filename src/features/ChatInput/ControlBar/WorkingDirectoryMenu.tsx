'use client';

import type { WorkingDirEntry } from '@lobechat/types';
import { getWorkingDirSourcePath } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Input, Popover, toast, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  SearchIcon,
  StarIcon,
  XIcon,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { openPickWorkingDirModal } from '@/features/WorkingDirectory';
import {
  getWorkingDirectoryName,
  getWorkingDirectoryPathString,
} from '@/helpers/workingDirectoryPath';
import { useLocalMachineDeviceIds } from '@/hooks/useLocalMachineDeviceIds';
import { electronSystemService } from '@/services/electron/system';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { isMacOS } from '@/utils/platform';

import DashedFolderIcon from './DashedFolderIcon';
import DirIcon from './DirIcon';
import { useWorkingDirectoryMenuActions } from './useWorkingDirectoryMenuActions';
import { visibleRecentWorkingDirs } from './visibleRecentWorkingDirs';
import { workingDirectoryChipStyles } from './workingDirectoryChipStyles';

// Show the in-place search box only once the list is long enough that scanning
// gets tedious — a short list doesn't need the extra chrome.
const SEARCH_THRESHOLD = 8;

const styles = stylex.create({
  badge: {
    flex: 'none',
    paddingInline: '5px',
    borderRadius: '999px',
    fontSize: '10px',
    lineHeight: '15px',
    color: cssVar.colorTextTertiary,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  chooseFolderItem: {
    cursor: 'pointer',
    paddingBlock: densityTokens['--lobe-density-space-sm'],
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    fontSize: '13px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    transition: 'background-color 0.2s',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  clearText: {
    cursor: 'pointer',
    paddingBlockStart: densityTokens['--lobe-density-space-xs'],
    paddingBlockEnd: '2px',
    paddingInline: '8px',
    fontSize: '11px',
    fontWeight: 500,
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },
    transition: 'color 0.2s',
  },
  dirItem: {
    cursor: 'pointer',
    paddingBlock: densityTokens['--lobe-density-space-xs'],
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    transition: 'background-color 0.2s',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  dirItemActive: { backgroundColor: cssVar.colorFillTertiary, backgroundImage: 'none' },
  dirName: {
    overflow: 'hidden',
    fontSize: '13px',
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dirPath: {
    overflow: 'hidden',
    fontSize: '11px',
    color: cssVar.colorTextDescription,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Reveal the row actions (open / set-default / remove) only on hover of the row
  // (the `defaultMarker` on `dirItem`).
  rowActions: {
    display: { default: 'none', [stylex.when.ancestor(':hover')]: 'flex' },
    flex: 'none',
    gap: '2px',
    alignItems: 'center',
  },
  scrollContainer: { overflowY: 'auto', maxHeight: '320px' },
  searchBar: {
    paddingBlock: '2px',
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorSplit,
  },
  sectionTitle: {
    paddingBlockStart: densityTokens['--lobe-density-space-xs'],
    paddingBlockEnd: '2px',
    paddingInline: '8px',
    fontSize: '11px',
    fontWeight: 500,
    color: cssVar.colorTextQuaternary,
  },
});

const isValidWorkingDirEntry = (entry: WorkingDirEntry): boolean =>
  !!getWorkingDirectoryPathString(entry.path);

type FolderEntry = { environmentId?: string; path: string; repoType?: 'git' | 'github' };

/** This machine: browse the filesystem via the native Electron folder dialog. */
const ChooseLocalFolderRow = memo<{
  defaultPath?: string;
  onPick: (entry: FolderEntry) => void | Promise<void>;
}>(({ defaultPath, onPick }) => {
  const { t } = useTranslation('device');
  const handleClick = async () => {
    try {
      const result = await electronSystemService.selectFolder({
        defaultPath: defaultPath || undefined,
        title: t('workingDirectory.selectFolder'),
      });
      if (result) await onPick({ path: result.path, repoType: result.repoType });
    } catch {
      toast.error(t('workingDirectory.addFolderFailed'));
    }
  };
  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.chooseFolderItem).className}
      gap={8}
      onClick={handleClick}
    >
      <Icon icon={FolderOpenIcon} />
      <span>{t('workingDirectory.chooseDifferentFolder')}</span>
    </Flexbox>
  );
});
ChooseLocalFolderRow.displayName = 'ChooseLocalFolderRow';

/** Browse the target device through its directory RPC. */
const AddRemoteFolderRow = memo<{
  defaultCwd?: string;
  deviceId?: string;
  onBeforeOpen: () => void;
  withEnvironment: boolean;
  onPick: (entry: FolderEntry) => void;
}>(({ defaultCwd, deviceId, onBeforeOpen, onPick, withEnvironment }) => {
  const { t } = useTranslation('device');

  const handleClick = () => {
    onBeforeOpen();
    // A folder picked on a device may go with a code environment. Only the
    // association is kept — nothing clones or sets up on the device.
    openPickWorkingDirModal({
      defaultPath: defaultCwd || undefined,
      deviceId,
      onPick,
      withEnvironment,
    });
  };
  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.chooseFolderItem).className}
      gap={8}
      onClick={handleClick}
    >
      <Icon icon={FolderPlusIcon} />
      <span>{t('workingDirectory.addFolder')}</span>
    </Flexbox>
  );
});
AddRemoteFolderRow.displayName = 'AddRemoteFolderRow';

interface WorkingDirectoryMenuProps {
  deviceDefaultCwd?: string;
  disabled?: boolean;
  emptyLabel?: string;
  isLocalDevice: boolean;
  onClear?: () => void | Promise<void>;
  onPick: (entry: WorkingDirEntry) => void | Promise<void>;
  selectedDir?: string;
  targetDeviceId?: string;
  variant?: 'chip' | 'field';
  withEnvironment?: boolean;
}

export const WorkingDirectoryMenu = ({
  deviceDefaultCwd,
  disabled,
  emptyLabel,
  isLocalDevice,
  onClear,
  onPick,
  selectedDir,
  targetDeviceId,
  variant = 'chip',
  withEnvironment = variant === 'chip',
}: WorkingDirectoryMenuProps) => {
  const { t } = useTranslation('device');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const { spaceBase } = useDensityTokens();
  const activeRowRef = useRef<HTMLDivElement>(null);

  const rawRecents = useDeviceStore(deviceSelectors.getDeviceWorkingDirs(targetDeviceId));
  const recents = useMemo(() => rawRecents.filter(isValidWorkingDirEntry), [rawRecents]);

  const clearDeviceDefaultCwd = useDeviceStore((s) => s.clearDeviceDefaultCwd);
  const removeDeviceWorkingDir = useDeviceStore((s) => s.removeDeviceWorkingDir);
  const updateDeviceCwd = useDeviceStore((s) => s.updateDeviceCwd);

  // Per-topic / per-Thread worktrees stay in `recents` (they keep file access
  // approved) but are not offered as places to pick.
  const listedRecents = useMemo(() => {
    const visible = visibleRecentWorkingDirs(recents, selectedDir);
    // A one-off selection may not have been saved to the device's history.
    if (variant === 'field' && selectedDir && !visible.some((r) => r.path === selectedDir))
      return [{ path: selectedDir }, ...visible];
    return visible;
  }, [recents, selectedDir, variant]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return listedRecents;
    return listedRecents.filter(
      (entry) =>
        getWorkingDirectoryName(entry.path)?.toLowerCase().includes(query) ||
        entry.path.toLowerCase().includes(query),
    );
  }, [listedRecents, search]);

  const showSearch = listedRecents.length > SEARCH_THRESHOLD;

  const changeOpen = (next: boolean) => {
    if (!next) setSearch('');
    setOpen(next);
  };

  // Scroll the current selection into view every time the picker opens — the
  // popover re-mounts its list at scrollTop=0, so a selected dir below the fold
  // would otherwise read as "nothing selected". Re-run when the filtered rows
  // change (search) so the active row, if still present, stays visible.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      activeRowRef.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, filtered.length]);

  /** A folder that may be new to the device: close once it is saved. */
  const pickFolder = async (entry: WorkingDirEntry) => {
    await onPick(entry);
    changeOpen(false);
  };

  // In a workspace this machine is listed under another id than its personal
  // one, which is all `isLocalDevice` compares.
  const localMachineIds = useLocalMachineDeviceIds();
  const isThisMachine =
    isLocalDevice || (!!targetDeviceId && localMachineIds.includes(targetDeviceId));

  const { clear, openInSystem, pickListed } = useWorkingDirectoryMenuActions({
    close: () => changeOpen(false),
    onClear,
    onPick,
  });

  const handleRemoveRecent = async (e: React.MouseEvent, entry: WorkingDirEntry) => {
    e.stopPropagation();
    if (!targetDeviceId) return;
    try {
      await removeDeviceWorkingDir(targetDeviceId, entry.path);
      toast.success({
        actions: [
          {
            label: t('workingDirectory.undo'),
            onClick: async () => {
              try {
                await updateDeviceCwd(targetDeviceId, entry, { setDefault: false });
              } catch {
                toast.error(t('workingDirectory.addFolderFailed'));
              }
            },
            variant: 'text',
          },
        ],
        title: t('workingDirectory.removed', {
          name: getWorkingDirectoryName(entry.path) ?? entry.path,
        }),
      });
    } catch {
      toast.error(t('workingDirectory.removeRecentFailed'));
    }
  };

  const handleToggleDefault = async (
    e: React.MouseEvent,
    entry: WorkingDirEntry,
    isDefault: boolean,
  ) => {
    e.stopPropagation();
    if (!targetDeviceId) return;

    try {
      if (isDefault) await clearDeviceDefaultCwd(targetDeviceId);
      else await updateDeviceCwd(targetDeviceId, entry, { setDefault: true });
    } catch {
      toast.error(t('workingDirectory.defaultUpdateFailed'));
    }
  };

  const openInSystemLabel = t(
    isMacOS() ? 'workingDirectory.openInFinder' : 'workingDirectory.openInFileManager',
  );

  const renderRow = (entry: WorkingDirEntry) => {
    const sourcePath = getWorkingDirSourcePath(entry);
    const isActive = sourcePath === selectedDir;
    const isDefault = !!deviceDefaultCwd && sourcePath === deviceDefaultCwd;
    const defaultActionLabel = t(
      isDefault ? 'workingDirectory.clearDefault' : 'workingDirectory.setDefault',
    );
    return (
      <Flexbox
        horizontal
        align={'center'}
        gap={8}
        key={entry.path}
        ref={isActive ? activeRowRef : undefined}
        className={
          stylex.props(stylex.defaultMarker(), styles.dirItem, isActive && styles.dirItemActive)
            .className
        }
        onClick={() => void pickListed(entry)}
      >
        <DirIcon repoType={entry.repoType} />
        <Flexbox flex={1} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6}>
            <div {...stylex.props(styles.dirName)}>
              {getWorkingDirectoryName(entry.path) ?? entry.path}
            </div>
            {isDefault && (
              <span {...stylex.props(styles.badge)}>{t('workingDirectory.defaultBadge')}</span>
            )}
          </Flexbox>
          <div {...stylex.props(styles.dirPath)}>{entry.path}</div>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={2} style={{ flex: 'none' }}>
          {/* The same Star toggles the device default in both directions. Remove
              (X) is hidden on the active row: you can't remove the selection out
              from under yourself. */}
          <div {...stylex.props(styles.rowActions)}>
            {/* Only this machine's folders exist in its file manager. */}
            {isThisMachine && (
              <ActionIcon
                aria-label={openInSystemLabel}
                icon={FolderSearchIcon}
                size={{ blockSize: 20, size: 13 }}
                title={openInSystemLabel}
                onClick={(e) => {
                  e.stopPropagation();
                  void openInSystem(entry.path);
                }}
              />
            )}
            <ActionIcon
              active={isDefault}
              aria-label={defaultActionLabel}
              aria-pressed={isDefault}
              icon={StarIcon}
              size={{ blockSize: 20, size: 13 }}
              title={defaultActionLabel}
              onClick={(e) => void handleToggleDefault(e, entry, isDefault)}
            />
            {!isActive && (
              <ActionIcon
                aria-label={t('workingDirectory.removeRecent')}
                icon={XIcon}
                size={{ blockSize: 20, size: 12 }}
                title={t('workingDirectory.removeRecent')}
                onClick={(e) => handleRemoveRecent(e, entry)}
              />
            )}
          </div>
          {isActive && (
            <Icon
              icon={CheckIcon}
              size={ICON_SIZE.xs}
              style={{ color: cssVar.colorSuccess, flex: 'none' }}
            />
          )}
        </Flexbox>
      </Flexbox>
    );
  };

  const content = (
    <Flexbox gap={4} style={{ maxWidth: 'calc(100vw - 48px)', width: 320 }}>
      {showSearch && (
        <div {...stylex.props(styles.searchBar)}>
          <Input
            autoFocus
            placeholder={t('workingDirectory.searchPlaceholder')}
            prefix={<Icon icon={SearchIcon} />}
            size="small"
            style={{ paddingInline: 0 }}
            value={search}
            variant="borderless"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}
      <Flexbox horizontal align={'center'} distribution={'space-between'}>
        <div {...stylex.props(styles.sectionTitle)}>{t('workingDirectory.recent')}</div>
        {onClear && (
          <div {...stylex.props(styles.clearText)} onClick={() => void clear()}>
            {t('workingDirectory.clear')}
          </div>
        )}
      </Flexbox>
      <div {...stylex.props(styles.scrollContainer)}>
        {filtered.length === 0 ? (
          <Flexbox
            align={'center'}
            justify={'center'}
            style={{
              color: cssVar.colorTextQuaternary,
              fontSize: 12,
              padding: `${spaceBase}px 8px`,
            }}
          >
            {search.trim() ? t('workingDirectory.noMatch') : t('workingDirectory.noRecent')}
          </Flexbox>
        ) : (
          filtered.map(renderRow)
        )}
      </div>

      {isLocalDevice ? (
        <ChooseLocalFolderRow defaultPath={selectedDir} onPick={pickFolder} />
      ) : (
        <AddRemoteFolderRow
          // Start the browser at the directory this conversation actually runs in
          // (topic / agent override first), not the bare home folder.
          defaultCwd={selectedDir || deviceDefaultCwd}
          deviceId={targetDeviceId}
          withEnvironment={withEnvironment}
          onBeforeOpen={() => changeOpen(false)}
          onPick={pickFolder}
        />
      )}
    </Flexbox>
  );

  const displayName = selectedDir
    ? (getWorkingDirectoryName(selectedDir) ?? selectedDir)
    : (emptyLabel ?? t('workingDirectory.unselected'));

  const trigger =
    variant === 'field' ? (
      <Button
        block
        aria-label={t('workingDirectory.title')}
        disabled={disabled}
        title={selectedDir}
      >
        <Flexbox horizontal align="center" gap={6} style={{ width: '100%', minWidth: 0 }}>
          <DirIcon
            repoType={recents.find((r) => r.path === selectedDir)?.repoType}
            size={ICON_SIZE.sm}
          />
          <span
            style={{
              flex: 1,
              textAlign: 'start',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {displayName}
          </span>
          <Icon icon={ChevronDownIcon} size={ICON_SIZE.sm} />
        </Flexbox>
      </Button>
    ) : (
      <div {...stylex.props(workingDirectoryChipStyles.chip)}>
        {selectedDir ? (
          <DirIcon
            repoType={recents.find((r) => r.path === selectedDir)?.repoType}
            size={ICON_SIZE.xs}
          />
        ) : (
          <DashedFolderIcon size={ICON_SIZE.xs} />
        )}
        <span {...stylex.props(workingDirectoryChipStyles.label)}>{displayName}</span>
        <Icon icon={ChevronDownIcon} />
      </div>
    );

  if (disabled) return trigger;
  return (
    <Popover
      content={content}
      open={open}
      placement="bottomLeft"
      styles={{ content: { padding: 4 } }}
      trigger="click"
      onOpenChange={changeOpen}
    >
      <div>
        {open || variant === 'field' ? (
          trigger
        ) : (
          <Tooltip title={selectedDir || t('workingDirectory.title')}>{trigger}</Tooltip>
        )}
      </div>
    </Popover>
  );
};
