'use client';

import { confirmModal, cssVar, Flexbox, Text } from '@lobehub/ui';
import { t } from 'i18next';
import { useTranslation } from 'react-i18next';

import type { FileUsageList } from '@/database/repositories/fileUsage';
import { useResourceManagerStore } from '@/features/ResourceManager/store';

import { loadDeleteUsages, summarizeDeleteUsage } from './deleteUsage';
import FileUsageRow from './FileUsageRow';

const DeleteUsageContent = ({ total, usages }: { total: number; usages: FileUsageList }) => {
  const { t } = useTranslation(['components', 'file']);

  return (
    <Flexbox gap={12}>
      <Text>{t('FileManager.actions.confirmDeleteUsed', { count: total })}</Text>
      {usages.items.length > 0 && (
        <Flexbox gap={8} style={{ maxHeight: 280, overflowY: 'auto' }}>
          {usages.items.map((usage) => (
            <FileUsageRow key={`${usage.kind}:${usage.id}`} usage={usage} variant={'delete'} />
          ))}
        </Flexbox>
      )}
      {usages.hiddenCount > 0 && (
        <Text color={cssVar.colorTextTertiary} fontSize={12}>
          {t('detail.usage.hidden', { count: usages.hiddenCount, ns: 'file' })}
        </Text>
      )}
    </Flexbox>
  );
};

interface ConfirmDeleteFileParams {
  /** Confirmation text when nothing uses the file, or its places cannot be read. */
  content: string;
  /** The `files.id` to look up; omit for folders and pages, which are not files. */
  fileId?: string;
  onOk: () => void;
}

/** Confirms deleting one resource, listing the places that still use it first. */
export const confirmDeleteFile = async ({ content, fileId, onOk }: ConfirmDeleteFileParams) => {
  const usages = fileId ? await loadDeleteUsages(fileId) : undefined;
  const total = usages ? usages.items.length + usages.hiddenCount : 0;

  confirmModal({
    content: usages && total > 0 ? <DeleteUsageContent total={total} usages={usages} /> : content,
    okButtonProps: { danger: true },
    okText:
      total > 0
        ? t('FileManager.actions.deleteAndRemove', { count: total, ns: 'components' })
        : undefined,
    onOk,
    title: t('delete', { ns: 'common' }),
  });
};

interface ConfirmDeleteFilesParams {
  /** Confirmation text when no selected file is in use, or usage cannot be read. */
  content: string;
  /** Number of selected items, as the selection shows it. */
  count: number;
  onOk: () => Promise<void>;
  /** The selected resource ids; a parsed upload's document id counts as its file. */
  resolveIds: () => Promise<string[]>;
}

/** Confirms a batch delete, adding up the places the selected files are still used in. */
export const confirmDeleteFiles = async ({
  content,
  count,
  onOk,
  resolveIds,
}: ConfirmDeleteFilesParams) => {
  const { selectAllState, selectedFileIds } = useResourceManagerStore.getState();
  const summary = await resolveIds().then(summarizeDeleteUsage, (error) => {
    console.error('Failed to resolve the selection before delete:', error);
    return undefined;
  });

  // The delete acts on the selection at confirm time. If it changed during the
  // lookup, this dialog would describe files other than the ones it deletes, so
  // open nothing; deleting again asks about the new selection.
  const after = useResourceManagerStore.getState();
  if (after.selectAllState !== selectAllState || after.selectedFileIds !== selectedFileIds) return;
  const places = summary?.places ?? 0;

  confirmModal({
    cancelText: t('cancel', { ns: 'common' }),
    content:
      places > 0
        ? t('FileManager.actions.confirmDeleteMultiFilesUsed', {
            count,
            ns: 'components',
            used: summary!.usedFiles,
          })
        : content,
    okButtonProps: { danger: true },
    okText:
      places > 0
        ? t('FileManager.actions.deleteAndRemove', { count: places, ns: 'components' })
        : t('delete', { ns: 'common' }),
    onOk,
    title: t('delete', { ns: 'common' }),
  });
};
