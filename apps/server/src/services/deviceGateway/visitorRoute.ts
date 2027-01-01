import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import type { LobeChatDatabase } from '@lobechat/database';
import {
  type AgentShareVisitorContext,
  isManagedCloudDevice,
  VISITOR_FENCE_TOOL_API,
  type VisitorFence,
  type VisitorFencedToolArguments,
} from '@lobechat/types';

import { DeviceModel } from '@/database/models/device';

/** The visitor fields a device decision reads. */
export type DeviceVisitor = Pick<
  AgentShareVisitorContext,
  'agentId' | 'visitorFence' | 'visitorUserId'
>;

/** How a run reaches a device: as its owner's run, behind a visitor's fence, or not at all. */
export type VisitorDeviceRoute =
  | { kind: 'plain' }
  | { fence: VisitorFence; kind: 'fenced' }
  | { kind: 'refused'; message: string };

export const VISITOR_DEVICE_REFUSED =
  'This device is not open to visitors of this shared Agent. Nothing was run. Do not retry; answer without it.';

/** A fenced call that reached a client too old to know the fence. It ran nothing. */
export const VISITOR_FENCE_OUTDATED =
  "The Agent owner's cloud machine must be updated before it can run anything for visitors. Nothing was run. Do not retry; tell the user that the Agent's owner has to update the machine.";

/**
 * Decides how a run may reach `deviceId`. The rule every device path of a share
 * visitor's run asks right before it dispatches:
 *
 * - The visitor's run has a fence: that device only, and only behind the fence.
 * - It has none: the owner's own computers, under the share's device grant (checked by the share
 *   gate). A managed cloud device is refused, whatever routed the run there.
 *
 * A run without a visitor is not touched.
 */
export const resolveVisitorDeviceRoute = async (
  serverDB: LobeChatDatabase | undefined,
  { deviceId, userId, workspaceId }: { deviceId: string; userId: string; workspaceId?: string },
  visitor: DeviceVisitor | undefined,
): Promise<VisitorDeviceRoute> => {
  if (!visitor) return { kind: 'plain' };

  const refused = { kind: 'refused', message: VISITOR_DEVICE_REFUSED } as const;
  if (visitor.visitorFence) {
    if (visitor.visitorFence.deviceId !== deviceId) return refused;
    return {
      fence: {
        agentId: visitor.agentId,
        sharedPaths: visitor.visitorFence.sharedPaths,
        visitorUserId: visitor.visitorUserId,
      },
      kind: 'fenced',
    };
  }

  if (!serverDB) return refused;
  const model = new DeviceModel(serverDB, userId, workspaceId);
  const device = workspaceId
    ? await model.findWorkspaceDeviceById(deviceId)
    : await model.findPersonalByDeviceId(deviceId);
  return !device || isManagedCloudDevice(device) ? refused : { kind: 'plain' };
};

/**
 * Whether a share visitor's run may call an MCP server that lives on a device. Such a server is the
 * owner's own process, with the owner's files and keys, so it cannot run behind a fence.
 */
export const visitorMayReachDeviceMcp = (
  visitor: Pick<AgentShareVisitorContext, 'canUseDevice' | 'visitorFence'>,
) => !!visitor.canUseDevice && !visitor.visitorFence;

/**
 * Wraps a tool call for the device's visitor fence. Only the local-system tools
 * run behind it; anything else (the browser, Computer Use) acts on the machine
 * itself and is refused.
 */
export const fenceToolCall = <T extends { apiName: string; arguments: string; identifier: string }>(
  fence: VisitorFence,
  toolCall: T,
): T | undefined => {
  if (toolCall.identifier !== LocalSystemIdentifier) return;

  // The owner's own sandbox setting is for the owner's runs. The fence replaces it, and a sandbox
  // could not start inside it.
  const {
    sandbox: _sandbox,
    sandboxNetwork: _sandboxNetwork,
    sandboxRoot: _sandboxRoot,
    ...params
  } = JSON.parse(toolCall.arguments) as Record<string, unknown>;
  const fenced: VisitorFencedToolArguments = {
    apiName: toolCall.apiName,
    arguments: JSON.stringify(params),
    fence,
  };
  return { ...toolCall, apiName: VISITOR_FENCE_TOOL_API, arguments: JSON.stringify(fenced) };
};
