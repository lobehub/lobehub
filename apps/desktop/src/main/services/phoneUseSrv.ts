import {
  createIphoneMirrorRuntime,
  type IphoneMirrorHost,
  type PhoneMirrorActionResult,
  type PhoneUseApiName,
  toPhoneUseToolOutput,
} from '@lobechat/device-control/iphone-mirror';

import type { App } from '@/core/App';
import { createLogger } from '@/utils/logger';

import AuvService from './auvSrv';
import { ServiceModule } from './index';

const logger = createLogger('services:PhoneUseSrv');

export type { PhoneMirrorActionResult, PhoneUseApiName };

/**
 * Owns Phone Use operations on the Desktop app (Phase 1A: macOS iPhone Mirroring).
 * Delegates OS window capture, OCR, and input delivery to the app-owned private AUV daemon.
 */
export default class PhoneUseService extends ServiceModule {
  private readonly hostOverrides?: Partial<IphoneMirrorHost>;

  constructor(app: App, hostOverrides?: Partial<IphoneMirrorHost>) {
    super(app);
    this.hostOverrides = hostOverrides;
  }

  private createRuntime() {
    const auvService = this.app.getService(AuvService);
    return createIphoneMirrorRuntime({
      runAuv: (argv) => auvService.runCommand({ argv }),
      ...this.hostOverrides,
    });
  }

  /**
   * Executes one typed Phone Use action against macOS iPhone Mirroring.
   * When `connect` detects missing macOS Screen Recording or Accessibility permissions,
   * automatically triggers the native floating Permission Guide when available.
   */
  async call(
    apiName: PhoneUseApiName,
    args: Record<string, unknown> = {},
  ): Promise<PhoneMirrorActionResult> {
    const runtime = this.createRuntime();
    const result = await runtime.dispatch(apiName, args);

    if (
      apiName === 'connect' &&
      result.missingPermissions &&
      result.missingPermissions.length > 0
    ) {
      const firstMissing = result.missingPermissions[0];
      if (firstMissing === 'screen' || firstMissing === 'accessibility') {
        void this.openPermissionGuide(firstMissing).catch((error) => {
          logger.debug('PermissionGuide failed to open for phone-use:', error);
        });
      }
    }

    return result;
  }

  async callGatewayTool(apiName: string, args: unknown) {
    const payload =
      typeof args === 'object' && args !== null && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {};
    const result = await this.call(apiName as PhoneUseApiName, payload);
    return toPhoneUseToolOutput(result);
  }

  async openPermissionGuide(permission: 'accessibility' | 'screen'): Promise<boolean> {
    if (!this.app.permissionGuide) return false;
    return this.app.permissionGuide.open(permission);
  }
}
