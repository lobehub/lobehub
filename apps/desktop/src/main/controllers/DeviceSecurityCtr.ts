import type {
  CheckMasterKeyParams,
  DeviceKeyStatus,
  DeviceSecurityProofResult,
  DeviceSecurityResult,
  MasterKeyCheckResult,
  MasterKeyShareResult,
  ShareMasterKeyParams,
} from '@lobechat/electron-client-ipc';

import DeviceSecuritySrv from '@/services/deviceSecuritySrv';

import { ControllerModule, IpcMethod } from './index';

export default class DeviceSecurityCtr extends ControllerModule {
  static override readonly groupName = 'deviceSecurity';

  private get service() {
    return this.app.getService(DeviceSecuritySrv);
  }

  afterAppReady() {
    void this.service.checkAtStartup();
  }

  @IpcMethod()
  async getStatus(): Promise<DeviceKeyStatus> {
    return this.service.getStatus();
  }

  @IpcMethod()
  async enroll(): Promise<DeviceSecurityResult> {
    return this.service.enroll();
  }

  @IpcMethod()
  async prove(challenge: string): Promise<DeviceSecurityProofResult> {
    return this.service.prove(challenge);
  }

  @IpcMethod()
  async remove(publicKey: string | undefined): Promise<DeviceSecurityResult> {
    return this.service.remove(publicKey);
  }

  @IpcMethod()
  async createMasterKey(userId: string): Promise<MasterKeyShareResult> {
    return this.service.createMasterKey(userId);
  }

  @IpcMethod()
  async shareMasterKey({
    device,
    own,
    userId,
  }: ShareMasterKeyParams): Promise<MasterKeyShareResult> {
    return this.service.shareMasterKey(userId, own, device);
  }

  @IpcMethod()
  async checkMasterKey({ share, userId }: CheckMasterKeyParams): Promise<MasterKeyCheckResult> {
    return this.service.checkMasterKey(userId, share);
  }
}
