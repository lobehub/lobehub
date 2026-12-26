import { isDesktop } from '@lobechat/const';
import type {
  SkillSyncDownloadParams,
  SkillSyncOutcome,
  SkillSyncRemoveParams,
  SkillSyncSwitchParams,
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

/** The page can be newer than the app around it, which then has no such IPC group. */
const isUnsupported = (error: unknown) =>
  error instanceof Error && error.message.includes('No handler registered');

/**
 * Skill sync of this computer: the desktop app only, and the personal library only, because
 * one folder cannot follow several libraries.
 */
export const useSkillSync = () => {
  const active = isDesktop && !useActiveWorkspaceId();
  const { error, revalidate } = useElectronStore((s) => s.useFetchSkillSync)(active);
  const snapshot = useElectronStore(skillSyncSelectors.snapshot, isEqual);

  const available = active && !isUnsupported(error);
  return {
    available,
    error: available ? error : undefined,
    refresh: revalidate,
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

const DONE = new Set<SkillSyncOutcome['action']>([
  'linked',
  'pulled',
  'pushed',
  'removed',
  'unchanged',
  'unlinked',
]);

/** Uploads and downloads the person asked for, with the result said once. */
export const useSkillSyncActions = () => {
  const { t } = useTranslation('setting');
  const [upload, download, removeHere, switchAgents, sync, refreshSkillSync] = useElectronStore(
    (s) => [
      s.uploadLocalSkills,
      s.downloadSkillsHere,
      s.removeLocalSkills,
      s.switchSkillAgents,
      s.syncSkillsNow,
      s.refreshSkillSync,
    ],
  );
  const [deleteAgentSkill, refreshAgentSkills] = useToolStore((s) => [
    s.deleteAgentSkill,
    s.refreshAgentSkills,
  ]);

  const problemText = ({ code, files, reason }: SkillSyncOutcome) => {
    if (code === 'credentials') return t('skillSync.note.credentials', { file: files?.[0] });
    if (code === 'different-skill') return t('skillCenter.access.differentSkill');
    if (code === 'folder-taken') return t('skillSync.note.folderTaken');
    if (code === 'followed') return t('skillCenter.access.followed');
    if (code === 'front-matter') return t('skillSync.note.frontMatter');
    return reason;
  };

  const run = async (
    work: () => Promise<SkillSyncOutcome[]>,
    /** What to say when all of it worked; nothing where the page shows it by itself. */
    done?: 'downloaded' | 'uploaded',
    failed?: string,
  ): Promise<boolean> => {
    let ok = false;
    try {
      const outcomes = await work();
      const left = outcomes.filter(({ action }) => !DONE.has(action));
      const count = outcomes.length - left.length;
      if (left.length > 0)
        toast.error({
          description: left.map((item) => `${item.name}: ${problemText(item)}`).join('\n'),
          title: failed ?? t('skillSync.toast.left', { count: left.length }),
        });
      else if (done) toast.success(t(`skillSync.toast.${done}`, { count }));
      ok = left.length === 0;
    } catch (error) {
      toast.error({
        description: error instanceof Error ? error.message : undefined,
        title: failed ?? t('skillSync.toast.failed'),
      });
    }
    await Promise.allSettled([isDesktop && refreshSkillSync(), refreshAgentSkills()]);
    return ok;
  };

  /** The page itself says what is left to decide, and why a run failed. */
  const syncNow = async (): Promise<void> => {
    try {
      const outcomes = await sync();
      const count = outcomes.filter(({ action }) => ['pulled', 'pushed'].includes(action)).length;
      toast.success(
        count > 0 ? t('skillSync.toast.synced', { count }) : t('skillSync.toast.nothingNew'),
      );
    } catch {
      // Kept as the snapshot's `lastError`.
    }
    await Promise.allSettled([refreshSkillSync(), refreshAgentSkills()]);
  };

  return {
    download: (params: SkillSyncDownloadParams) => run(() => download(params), 'downloaded'),
    openFolder: (dir: string) =>
      void localFileService.openLocalFolder({ isDirectory: true, path: dir }),
    /** Folders on this computer and skills of the library, which works in the browser too. */
    remove: ({ dirs, ids }: SkillSyncRemoveParams & { ids: string[] }) =>
      run(
        async () => {
          // The folders first: they can be put back, so a failure here leaves the library alone.
          const outcomes = dirs.length > 0 ? await removeHere({ dirs }) : [];
          if (outcomes.every(({ action }) => DONE.has(action)))
            for (const id of ids) await deleteAgentSkill(id);
          return outcomes;
        },
        undefined,
        t('skillCenter.delete.failed'),
      ),
    switchAgents: (params: SkillSyncSwitchParams) => run(() => switchAgents(params)),
    syncNow,
    upload: (params: SkillSyncUploadParams) => run(() => upload(params), 'uploaded'),
  };
};

export type SkillSyncRun = ReturnType<typeof useSkillSyncRun>;

/** The same actions with one shared "running", for a page where only one can be meant. */
export const useSkillSyncRun = (onSettled?: () => unknown) => {
  const { download, openFolder, syncNow, upload } = useSkillSyncActions();
  const [running, setRunning] = useState(false);

  const track = async (work: Promise<unknown>) => {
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
    syncNow: () => void track(syncNow()),
    upload: (params: SkillSyncUploadParams) => void track(upload(params)),
  };
};
