import { isDesktop } from '@lobechat/const';
import type {
  SkillSyncDownloadParams,
  SkillSyncEntry,
  SkillSyncOutcome,
  SkillSyncUploadParams,
} from '@lobechat/electron-client-ipc';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { toast } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { localFileService } from '@/services/electron/localFileService';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';
import { useToolStore } from '@/store/tool';

const NO_ENTRIES: SkillSyncEntry[] = [];

/** The page can be newer than the app around it, which then has no such IPC group. */
const isUnsupported = (error: unknown) =>
  error instanceof Error && error.message.includes('No handler registered');

/**
 * Skill sync of this computer: the desktop app only, and the personal library only, because
 * one folder cannot follow several libraries.
 */
export const useSkillSync = () => {
  const active = isDesktop && !useActiveWorkspaceId();
  const { error, isValidating, revalidate } = useElectronStore((s) => s.useFetchSkillSync)(active);
  const snapshot = useElectronStore(skillSyncSelectors.snapshot, isEqual);
  const localEntries = useElectronStore(skillSyncSelectors.localEntries, isEqual);
  const setSkillAutoSync = useElectronStore((s) => s.setSkillAutoSync);

  const available = active && !isUnsupported(error);
  return {
    available,
    error: available ? error : undefined,
    isValidating,
    localEntries: available ? localEntries : NO_ENTRIES,
    /** Syncs again when it is on: reading the state would only repeat what the last run said. */
    refresh: async () => {
      if (snapshot?.autoSync) await setSkillAutoSync(true).catch(() => {});
      await revalidate();
    },
    snapshot: available ? snapshot : undefined,
  };
};

/** Brings in what an automatic run changed. Mounted once, with the sidebar. */
export const useSkillSyncUpdates = () => {
  const active = isDesktop && !useActiveWorkspaceId();
  // Through the hook, so a comparison that fails shows as its error.
  const { revalidate } = useElectronStore((s) => s.useFetchSkillSync)(active);
  const refreshAgentSkills = useToolStore((s) => s.refreshAgentSkills);

  useWatchBroadcast('skillSyncUpdated', () => {
    if (active) void Promise.allSettled([revalidate(), refreshAgentSkills()]);
  });
};

/** Uploads and downloads the person asked for, with the result said once. */
export const useSkillSyncActions = () => {
  const { t } = useTranslation('setting');
  const [upload, download, refreshSkillSync] = useElectronStore((s) => [
    s.uploadLocalSkills,
    s.downloadSkillsHere,
    s.refreshSkillSync,
  ]);
  const refreshAgentSkills = useToolStore((s) => s.refreshAgentSkills);

  const problemText = ({ code, files, reason }: SkillSyncOutcome) => {
    if (code === 'credentials') return t('skillSync.note.credentials', { file: files?.[0] });
    if (code === 'folder-taken') return t('skillSync.note.folderTaken');
    if (code === 'front-matter') return t('skillSync.note.frontMatter');
    return reason;
  };

  const run = async (
    work: () => Promise<SkillSyncOutcome[]>,
    done: 'downloaded' | 'uploaded',
  ): Promise<void> => {
    try {
      const outcomes = await work();
      const left = outcomes.filter(
        ({ action }) => !['pulled', 'pushed', 'unchanged'].includes(action),
      );
      const count = outcomes.length - left.length;
      if (left.length > 0)
        toast.error({
          description: left.map((item) => `${item.name}: ${problemText(item)}`).join('\n'),
          title: t('skillSync.toast.left', { count: left.length }),
        });
      else toast.success(t(`skillSync.toast.${done}`, { count }));
    } catch (error) {
      toast.error({
        description: error instanceof Error ? error.message : undefined,
        title: t('skillSync.toast.failed'),
      });
    }
    await Promise.allSettled([refreshSkillSync(), refreshAgentSkills()]);
  };

  return {
    download: (params: SkillSyncDownloadParams) => run(() => download(params), 'downloaded'),
    openFolder: (dir: string) =>
      void localFileService.openLocalFolder({ isDirectory: true, path: dir }),
    upload: (params: SkillSyncUploadParams) => run(() => upload(params), 'uploaded'),
  };
};

export type SkillSyncRun = ReturnType<typeof useSkillSyncRun>;

/** The same actions with one shared "running", for a page where only one can be meant. */
export const useSkillSyncRun = (onSettled?: () => unknown) => {
  const { download, openFolder, upload } = useSkillSyncActions();
  const [running, setRunning] = useState(false);

  const track = async (work: Promise<void>) => {
    setRunning(true);
    try {
      await work;
      await onSettled?.();
    } finally {
      setRunning(false);
    }
  };

  return {
    download: (params: SkillSyncDownloadParams) => void track(download(params)),
    openFolder,
    running,
    upload: (params: SkillSyncUploadParams) => void track(upload(params)),
  };
};
