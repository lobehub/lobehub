import type { SkillSyncDownloadParams, SkillSyncUploadParams } from '@lobechat/electron-client-ipc';

import { ensureElectronIpc } from '@/utils/electron/ipc';

/** Skill folders on this computer and the personal library (`skillSync.*` IPC group). */
class ElectronSkillSyncService {
  getSnapshot = () => ensureElectronIpc().skillSync.getSnapshot();

  readSkill = (dir: string) => ensureElectronIpc().skillSync.readSkill(dir);

  setAutoSync = (enabled: boolean) => ensureElectronIpc().skillSync.setAutoSync(enabled);

  syncNow = () => ensureElectronIpc().skillSync.syncNow();

  upload = (params: SkillSyncUploadParams) => ensureElectronIpc().skillSync.upload(params);

  download = (params: SkillSyncDownloadParams) => ensureElectronIpc().skillSync.download(params);
}

export const electronSkillSyncService = new ElectronSkillSyncService();
