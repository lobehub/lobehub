import { confirmModal, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { t } from 'i18next';
import { FolderIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { getDeviceActionErrorMessage } from './deviceActionError';

/** Shape of `listDeviceBoundDirectories` / `listWorkspaceDeviceBoundDirectories`. */
export interface DeviceBoundDirectories {
  directories: { name: string; path: string; projectId: string; projectName: string }[];
  hiddenCount: number;
  total: number;
}

const MAX_LISTED = 5;

export const BoundDirectoriesNotice = ({ bound }: { bound: DeviceBoundDirectories }) => {
  const listed = bound.directories.slice(0, MAX_LISTED);
  const more = bound.directories.length - listed.length + bound.hiddenCount;
  return (
    <Flexbox gap={8}>
      <Text weight={500}>
        {t('devices.remove.boundDirectories.title', { count: bound.total, ns: 'setting' })}
      </Text>
      <Flexbox gap={4}>
        {listed.map((dir) => (
          <Flexbox horizontal align={'center'} gap={6} key={`${dir.projectId}:${dir.path}`}>
            <Icon icon={FolderIcon} />
            <Text ellipsis style={{ minWidth: 0 }}>
              {dir.projectName}
              <Text as={'span'} type={'secondary'}>
                {` · ${dir.path}`}
              </Text>
            </Text>
          </Flexbox>
        ))}
        {more > 0 && (
          <Text type={'secondary'}>
            {t('devices.remove.boundDirectories.more', { count: more, ns: 'setting' })}
          </Text>
        )}
      </Flexbox>
      <Text type={'secondary'}>{t('devices.remove.boundDirectories.desc', { ns: 'setting' })}</Text>
    </Flexbox>
  );
};

export interface ConfirmRemoveDeviceOptions {
  content: ReactNode;
  /** Loads the folders removing the device would unbind. */
  loadBoundDirectories: () => Promise<DeviceBoundDirectories>;
  okText: string;
  /** Runs the removal; `unbindDirectories` is the user's confirmation. */
  remove: (unbindDirectories: boolean) => Promise<unknown>;
  title: string;
}

/**
 * Remove confirmation that first asks the server what the removal unbinds. A
 * device with project folders bound to it gets them listed and an explicit
 * "unbind and remove" action; the server refuses to unbind without that
 * confirmation, so a folder bound after the dialog opened is never dropped
 * silently.
 */
export const confirmRemoveDevice = async ({
  content,
  loadBoundDirectories,
  okText,
  remove,
  title,
}: ConfirmRemoveDeviceOptions) => {
  let bound: DeviceBoundDirectories;
  try {
    bound = await loadBoundDirectories();
  } catch (error) {
    toast.error(getDeviceActionErrorMessage(error));
    return;
  }
  const unbind = bound.total > 0;

  confirmModal({
    content: unbind ? (
      <Flexbox gap={16}>
        <div style={{ whiteSpace: 'pre-wrap' }}>{content}</div>
        <BoundDirectoriesNotice bound={bound} />
      </Flexbox>
    ) : (
      content
    ),
    okButtonProps: { danger: true },
    okText: unbind ? t('devices.remove.boundDirectories.ok', { ns: 'setting' }) : okText,
    onOk: async () => {
      await remove(unbind);
    },
    title,
  });
};
