import {
  describeGatewayRequestFailure,
  describeGatewayResponseFailure,
  DeviceTransportErrorCode,
  type DeviceTransportFailure,
  type DeviceUnavailableErrorData,
} from '@lobechat/device-gateway-client';
import { isRecord, pickString } from '@lobechat/utils/object';

import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { settleFailedResult } from '../toolExecution/normalizeExecutionError';
import { withoutDeviceReplay } from '../toolExecution/serverRuntimes/withoutDeviceReplay';

/** What the card of a failed call stores and what the model reads. */
export type FailedCall = { content: string; error: Record<string, unknown> };

/** The worker sends its own calls to a device, so it names why one was never
 * delivered. The explanation and the stored error are those of the gateway
 * client, which the previous engine sent the same calls through. */
const undelivered: Record<string, () => DeviceTransportFailure> = {
  DEVICE_OFFLINE: () => describeGatewayResponseFailure(503, 'DEVICE_OFFLINE', 'tool call'),
  [DeviceTransportErrorCode.GatewayUnreachable]: () =>
    describeGatewayRequestFailure(
      Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }),
      'tool call',
    ),
  [DeviceTransportErrorCode.NoCapableClient]: () =>
    describeGatewayResponseFailure(
      503,
      JSON.stringify({ error: 'NO_CAPABLE_CONNECTION', success: false }),
      'tool call',
    ),
};

const isDeviceMcp = (tool?: ToolDefinition) => tool?.scopes[2] === 'mcp.device.v1';

function settle(
  tool: ToolDefinition | undefined,
  content: string,
  error: unknown,
  errorData?: DeviceUnavailableErrorData,
): FailedCall {
  const message = pickString(error) || (isRecord(error) && pickString(error.message)) || content;
  const settled = settleFailedResult(
    withoutDeviceReplay({
      content,
      error: isDeviceMcp(tool) ? { code: 'MCP_DEVICE_EXECUTION_ERROR', message } : error,
      errorData,
      success: false,
    }),
  );
  return { content: settled.content, error: settled.error as Record<string, unknown> };
}

/** A failed call that no tool runtime of this host has seen. */
export function describeFailedCall(
  result: Record<string, unknown>,
  tool?: ToolDefinition,
): FailedCall {
  const { content, error, executed } = result;
  const text =
    typeof content === 'string' ? content : content == null ? '' : JSON.stringify(content);
  const code = executed === false && isRecord(error) ? pickString(error.code) : undefined;
  if (code && Object.hasOwn(undelivered, code)) {
    const failure = undelivered[code]();
    return settle(tool, failure.content, failure.error);
  }
  // A device that fails with nothing to say must not read as an empty result.
  return settle(tool, text || pickString(error) || '', error);
}

/** The device got the call and never answered. It may still be running. */
export function describeDeviceTimeout(tool?: ToolDefinition): FailedCall {
  const { content, error } = describeGatewayRequestFailure(
    Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
    'tool call',
  );
  return settle(tool, content, error);
}

/** The device left the registry before the call was sent. */
export function describeMissingDevice(
  target: { deviceId: string; workspaceId?: string },
  tool?: ToolDefinition,
): FailedCall {
  const { content, data, error } = describeGatewayResponseFailure(
    404,
    DeviceTransportErrorCode.DeviceNotFound,
    'tool call',
    target,
  );
  return settle(
    tool,
    target.workspaceId
      ? 'The workspace device is no longer registered or visible for this run.'
      : content,
    error,
    data,
  );
}
