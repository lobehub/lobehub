import type { BuiltinToolResult } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import {
  type PhoneUseAnyParams,
  PhoneUseApiName,
  type PhoneUseApiNameType,
  PhoneUseIdentifier,
} from '../../types';

class PhoneUseExecutor extends BaseExecutor<typeof PhoneUseApiName> {
  readonly identifier = PhoneUseIdentifier;
  protected readonly apiEnum = PhoneUseApiName;

  private run = async (
    apiName: PhoneUseApiNameType,
    params: PhoneUseAnyParams = {},
  ): Promise<BuiltinToolResult> => {
    try {
      const { electronPhoneUseService } = await import('@/services/electron/phoneUse');
      const { reasoning: _reasoning, ...payload } = params ?? {};
      const result = await electronPhoneUseService.call(apiName, payload);
      return {
        content: JSON.stringify(result),
        ...(result.ok
          ? {}
          : {
              error: {
                body: result,
                message: result.error || `Phone Use action "${apiName}" failed`,
                type: 'PluginServerError',
              },
            }),
        state: result,
        success: result.ok,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: message,
        error: { body: error, message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  getStatus = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.getStatus, params);
  connect = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.connect, params);
  observe = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.observe, params);
  openApp = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.openApp, params);
  tap = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.tap, params);
  swipe = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.swipe, params);
  typeText = (params: PhoneUseAnyParams = {}) => this.run(PhoneUseApiName.typeText, params);
  pressShortcut = (params: PhoneUseAnyParams = {}) =>
    this.run(PhoneUseApiName.pressShortcut, params);
  requestUserTakeover = (params: PhoneUseAnyParams = {}) =>
    this.run(PhoneUseApiName.requestUserTakeover, params);
}

export const phoneUseExecutor = new PhoneUseExecutor();
