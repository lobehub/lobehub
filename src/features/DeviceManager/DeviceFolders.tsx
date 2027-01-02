'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Input, SortableList, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FolderOpenIcon, FolderPlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import DirIcon from '@/features/ChatInput/ControlBar/DirIcon';
import { openAddWorkingDirModal } from '@/features/WorkingDirectory';
import { deviceService } from '@/services/device';
import { electronSystemService } from '@/services/electron/system';
import { nextWorkingDirs } from '@/store/device';

import FieldLabel from './FieldLabel';
import type { DeviceUpdate } from './useDeviceUpdate';

const styles = stylex.create({
  path: {
    overflow: 'hidden',
    flex: '1',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  recentItem: { paddingBlock: '8px', paddingInline: '8px' },
});

interface DeviceFoldersProps {
  canEdit: boolean;
  device: DeviceListItem;
  isCurrent?: boolean;
  update: DeviceUpdate;
}

/**
 * Folders tab of the device detail page: the default working directory and
 * the recent ones agents pick from. Every edit saves on the spot.
 */
const DeviceFolders = ({ canEdit, device, isCurrent, update }: DeviceFoldersProps) => {
  const { t } = useTranslation(['setting', 'device']);
  const [cwd, setCwd] = useState(device.defaultCwd ?? '');
  // Normalized once: every read and write below goes through this local.
  const workingDirs = device.workingDirs ?? [];
  // Only the machine you're on can browse its own filesystem natively.
  const canBrowse = !!isCurrent && isDesktop;

  const commitCwd = (value: string, repoType?: 'git' | 'github') => {
    const trimmed = value.trim();
    update.mutate({
      defaultCwd: trimmed || null,
      deviceId: device.deviceId,
      // Setting a default cwd also seeds the working-dirs list.
      workingDirs: trimmed
        ? nextWorkingDirs({ path: trimmed, repoType }, workingDirs)
        : workingDirs,
    });
  };

  const handleCwdBlur = () => {
    if (cwd.trim() === (device.defaultCwd ?? '')) return;
    commitCwd(cwd);
  };

  const handleBrowse = async () => {
    const result = await electronSystemService.selectFolder({
      defaultPath: cwd.trim() || undefined,
      title: t('devices.edit.defaultCwd'),
    });
    if (result?.path) {
      setCwd(result.path);
      commitCwd(result.path, result.repoType);
    }
  };

  const addRecent = (entry: { path: string; repoType?: 'git' | 'github' }) => {
    update.mutate({
      deviceId: device.deviceId,
      workingDirs: nextWorkingDirs(entry, workingDirs),
    });
  };

  const handleAddRecent = async () => {
    // Browse this machine natively; other devices use the shared remote browser.
    if (canBrowse) {
      const result = await electronSystemService.selectFolder({
        title: t('devices.detail.addDir'),
      });
      if (result?.path) addRecent({ path: result.path, repoType: result.repoType });
      return;
    }

    openAddWorkingDirModal({
      defaultPath: device.defaultCwd || undefined,
      deviceId: device.deviceId,
      onSubmit: async (path) => {
        const result = await deviceService.statPath(device.deviceId, path);
        if (result) {
          if (!result.exists) return t('device:workingDirectory.pathNotExist');
          if (!result.isDirectory) return t('device:workingDirectory.pathNotDirectory');
        }
        addRecent({ path, repoType: result?.repoType });
        return undefined;
      },
      placeholder: device.defaultCwd || undefined,
    });
  };

  const handleRemoveRecent = (path: string) => {
    update.mutate({
      deviceId: device.deviceId,
      workingDirs: workingDirs.filter((d) => d.path !== path),
    });
  };

  const handleReorderRecent = (items: { id: string }[]) => {
    // SortableList items are keyed by path; map ids back to their entries so the
    // detected repoType survives a reorder.
    const byPath = new Map(workingDirs.map((d) => [d.path, d]));
    update.mutate({
      deviceId: device.deviceId,
      workingDirs: items.map((item) => byPath.get(item.id) ?? { path: item.id }),
    });
  };

  return (
    <Flexbox gap={20}>
      {/* ─── Default working directory ─── */}
      <Flexbox gap={8}>
        <FieldLabel>{t('devices.edit.defaultCwd')}</FieldLabel>
        {canEdit ? (
          <Flexbox horizontal gap={8}>
            <Input
              placeholder={t('devices.edit.defaultCwdPlaceholder')}
              value={cwd}
              onBlur={handleCwdBlur}
              onChange={(e) => setCwd(e.target.value)}
              onPressEnter={handleCwdBlur}
            />
            {canBrowse && (
              <Button icon={<Icon icon={FolderOpenIcon} />} onClick={handleBrowse}>
                {t('devices.edit.browse')}
              </Button>
            )}
          </Flexbox>
        ) : device.defaultCwd ? (
          // Code font only when there's an actual path to read; empty falls back
          // to the same dash style as Name so the two fields look consistent.
          <Text className={stylex.props(styles.path).className}>{device.defaultCwd}</Text>
        ) : (
          <Text type={'secondary'}>—</Text>
        )}
      </Flexbox>

      {/* ─── Recent directories ─── */}
      <Flexbox gap={8}>
        <FieldLabel
          extra={
            canEdit && (
              <ActionIcon
                icon={FolderPlusIcon}
                size={'small'}
                title={t('devices.detail.addDir')}
                onClick={handleAddRecent}
              />
            )
          }
        >
          {t('devices.detail.recentDirs')}
        </FieldLabel>
        {workingDirs.length === 0 ? (
          <Text fontSize={12} type={'secondary'}>
            {t('devices.detail.noRecent')}
          </Text>
        ) : canEdit ? (
          <SortableList
            items={workingDirs.map((d) => ({ id: d.path, repoType: d.repoType }))}
            renderItem={(item: { id: string; repoType?: 'git' | 'github' }) => (
              <SortableList.Item
                className={stylex.props(styles.recentItem).className}
                id={item.id}
                variant={'filled'}
              >
                <SortableList.DragHandle />
                <DirIcon repoType={item.repoType} />
                <Text className={stylex.props(styles.path).className} title={item.id}>
                  {item.id}
                </Text>
                <ActionIcon
                  icon={XIcon}
                  size={'small'}
                  title={t('delete', { ns: 'common' })}
                  onClick={() => handleRemoveRecent(item.id)}
                />
              </SortableList.Item>
            )}
            onChange={handleReorderRecent}
          />
        ) : (
          // Read-only listing: same row layout minus the drag handle and the
          // remove button. Keeps the path + repo type icon visible for context.
          workingDirs.map((d) => (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.recentItem).className}
              gap={8}
              key={d.path}
            >
              <DirIcon repoType={d.repoType} />
              <Text className={stylex.props(styles.path).className} title={d.path}>
                {d.path}
              </Text>
            </Flexbox>
          ))
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default DeviceFolders;
