import PhoneUseService, {
  type PhoneMirrorActionResult,
  type PhoneUseApiName,
} from '@/services/phoneUseSrv';

import { ControllerModule, IpcMethod } from './index';

/** Electron IPC seam for the main-process Phone Use (iPhone Mirroring) runtime. */
export default class PhoneUseCtr extends ControllerModule {
  static override readonly groupName = 'phoneUse';

  private get service() {
    return this.app.getService(PhoneUseService);
  }

  /**
   * Executes one typed Phone Use action against macOS iPhone Mirroring.
   *
   * Triggering workflow:
   *
   * {@link IpcMethod}
   *   -> `phoneUse.call`
   *     -> {@link PhoneUseCtr.call}
   *
   * Upstream:
   * - `lobe-phone-use` client executor (`electronPhoneUseService.call`)
   *
   * Downstream:
   * - {@link PhoneUseService.call}
   */
  @IpcMethod()
  async call(params: {
    apiName: PhoneUseApiName;
    args?: Record<string, unknown>;
  }): Promise<PhoneMirrorActionResult> {
    return this.service.call(params.apiName, params.args ?? {});
  }

  /**
   * Opens the native macOS Permission Guide for Screen Recording or Accessibility.
   */
  @IpcMethod()
  async openPermissionGuide(permission: 'accessibility' | 'screen'): Promise<boolean> {
    return this.service.openPermissionGuide(permission);
  }
}
