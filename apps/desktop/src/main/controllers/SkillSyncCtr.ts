import type {
  LocalSkillContent,
  SkillSyncDownloadParams,
  SkillSyncOutcome,
  SkillSyncRemoveParams,
  SkillSyncSnapshot,
  SkillSyncSwitchParams,
  SkillSyncUploadParams,
} from '@lobechat/electron-client-ipc';

import { readLocalSkill } from '@/modules/localSkill';
import SkillSyncService from '@/services/skillSyncSrv';

import { ControllerModule, IpcMethod } from './index';

/** Skill folders on this computer and the signed-in account's library. */
export default class SkillSyncCtr extends ControllerModule {
  static override readonly groupName = 'skillSync';

  private get service() {
    return this.app.getService(SkillSyncService);
  }

  afterFirstFrame() {
    this.service.start();
  }

  @IpcMethod()
  async getSnapshot(): Promise<SkillSyncSnapshot> {
    return this.service.getSnapshot();
  }

  @IpcMethod()
  async setAutoSync(enabled: boolean): Promise<void> {
    await this.service.setAutoSync(enabled);
  }

  @IpcMethod()
  async syncNow(): Promise<SkillSyncOutcome[]> {
    return this.service.syncNow();
  }

  @IpcMethod()
  async upload(params: SkillSyncUploadParams): Promise<SkillSyncOutcome[]> {
    return this.service.upload(params);
  }

  @IpcMethod()
  async download(params: SkillSyncDownloadParams): Promise<SkillSyncOutcome[]> {
    return this.service.download(params);
  }

  /** Gives skills to agents on this computer, or takes them away. */
  @IpcMethod()
  async switchAgents(params: SkillSyncSwitchParams): Promise<SkillSyncOutcome[]> {
    return this.service.switchAgents(params);
  }

  /** Takes skill folders off this computer; they move to the CLI's backups. */
  @IpcMethod()
  async remove(params: SkillSyncRemoveParams): Promise<SkillSyncOutcome[]> {
    return this.service.remove(params);
  }

  @IpcMethod()
  async readSkill(dir: string): Promise<LocalSkillContent> {
    return readLocalSkill(dir);
  }
}
