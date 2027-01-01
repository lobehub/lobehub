import {
  PhoneUseApiName,
  type PhoneUseApiNameType,
  PhoneUseIdentifier,
} from '@lobechat/builtin-tool-phone-use';
import { BRANDING_NAME } from '@lobechat/business-const';

import { deviceGateway } from '@/server/services/deviceGateway';
import { executeAuthorizedDeviceToolCall } from '@/server/services/deviceGateway/authorizedToolCall';

import { resolveRunWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';
import { withoutDeviceReplay } from './withoutDeviceReplay';

export const PHONE_USE_DEVICE_UNAVAILABLE_ERROR_CODE = 'PHONE_USE_DEVICE_UNAVAILABLE';

const API_NAMES = Object.values(PhoneUseApiName) as PhoneUseApiNameType[];

export const phoneUseRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId) throw new Error('userId is required for Phone Use device proxy execution');
    if (!context.activeDeviceId) {
      throw new Error('activeDeviceId is required for Phone Use device proxy execution');
    }

    let workspaceIdPromise: Promise<string | undefined> | undefined;
    const getDeviceWorkspaceId = () => (workspaceIdPromise ??= resolveRunWorkspaceId(context));

    const forward = async (apiName: PhoneUseApiNameType, args: unknown) => {
      const workspaceId = await getDeviceWorkspaceId();
      const desktop = await deviceGateway.readDeviceSystemInfo(
        context.userId!,
        context.activeDeviceId!,
        workspaceId,
        { clientKinds: ['desktop'] },
      );

      if (desktop.ok && !desktop.systemInfo.supportedTools?.includes(PhoneUseIdentifier)) {
        const message =
          `The selected desktop device (${context.activeDeviceId}) does not report Phone Use (macOS iPhone Mirroring) support. ` +
          `Open the latest ${BRANDING_NAME} Desktop app on macOS 15+ and retry.`;
        return {
          content: message,
          error: { code: PHONE_USE_DEVICE_UNAVAILABLE_ERROR_CODE, message },
          success: false,
        };
      }

      return withoutDeviceReplay(
        await executeAuthorizedDeviceToolCall(
          context.serverDB,
          {
            clientKinds: ['desktop'],
            deviceId: context.activeDeviceId!,
            operationId: context.operationId,
            userId: context.userId!,
            workspaceId,
          },
          {
            apiName,
            arguments: JSON.stringify(args ?? {}),
            identifier: PhoneUseIdentifier,
          },
          context.executionTimeoutMs,
        ),
      );
    };

    return Object.fromEntries(
      API_NAMES.map((apiName) => [apiName, (args: unknown) => forward(apiName, args)]),
    );
  },
  identifier: PhoneUseIdentifier,
};
