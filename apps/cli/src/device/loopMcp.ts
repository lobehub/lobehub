import {
  type GatewayClient,
  normalizeDeviceGatewayUrl,
  type ToolCallRequestMessage,
} from '@lobechat/device-gateway-client';
import { z } from 'zod';

import type { resolveToken } from '../auth/resolveToken';
import { type DeviceMcpCallResult, executeDeviceMcpCall } from './mcp';
import { trustedMcpRoots } from './mcpRoots';

function failureMessage(output: DeviceMcpCallResult) {
  if (output.success)
    return 'Device MCP result exceeded the authorized budget. Do not repeat the tool.';
  switch (output.preflightFailure) {
    case 'schema': {
      return 'Device MCP input schema changed. The tool did not run. Review the new parameters before approving a new request.';
    }
    case 'readOnly': {
      return 'The device no longer declares this MCP tool read-only. The tool did not run. Review its permissions before requesting approval.';
    }
    case 'unavailable': {
      return 'Device MCP tool is no longer available. The tool did not run. Refresh the tool list before requesting approval.';
    }
    default: {
      return output.toolReportedError
        ? 'Device MCP tool reported an error.'
        : 'Device MCP completion was not confirmed. Do not repeat the tool automatically.';
    }
  }
}

const id = z.string().min(1).max(512);
const ticket = z
  .object({ actionId: id, dispatchId: id, proof: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const fields = z.record(z.string(), z.string());
const invocation = z
  .object({
    apiName: id,
    expectedSchema: z.record(z.string(), z.unknown()),
    requireReadOnly: z.literal(true).optional(),
    arguments: z.string().max(256 * 1024),
    params: z.discriminatedUnion('type', [
      z
        .object({
          type: z.literal('stdio'),
          protocolVersion: z.enum(['legacy', '2026-07-28']).optional(),
          name: id,
          command: z.string().min(1),
          args: z.array(z.string()),
          env: fields.optional(),
        })
        .strict(),
      z
        .object({
          type: z.literal('http'),
          protocolVersion: z.enum(['legacy', '2026-07-28']).optional(),
          transport: z.enum(['sse', 'streamable']).optional(),
          name: id,
          url: z.string().url(),
          headers: fields.optional(),
          auth: z
            .object({
              type: z.enum(['none', 'bearer', 'oauth2']),
              accessToken: z.string().optional(),
              token: z.string().optional(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    ]),
  })
  .strict();

type Options = {
  cancel?: AbortSignal;
  client: Pick<GatewayClient, 'sendToolCallResponse' | 'reportToolCallCompletion'>;
  getAuth: () => Awaited<ReturnType<typeof resolveToken>> | undefined;
  deviceId: string;
  signal: AbortSignal;
  workspaceId?: string;
};

/** Transmit a single-use proof, never an endpoint supplied by a device frame.
 * The authoritative server checks the original operation, installation and
 * arguments. A lost redemption must not execute the tool a second time. */
export async function runDeviceMcp(request: ToolCallRequestMessage, options: Options) {
  const { requestId, operationId, completion, toolCall } = request;
  const { client, deviceId, workspaceId, signal, getAuth } = options;
  const auth = getAuth();
  const server = auth && normalizeDeviceGatewayUrl(auth.serverUrl);
  if (
    !server ||
    !auth?.token ||
    auth.tokenType === 'serviceToken' ||
    !operationId ||
    !completion?.toolCallId ||
    toolCall.params ||
    toolCall.identifier !== 'lobe-device-mcp' ||
    toolCall.apiName !== 'execute' ||
    toolCall.type !== 'tool'
  )
    throw new Error('Invalid device MCP request');
  const proof = ticket.parse(JSON.parse(toolCall.arguments));
  const timeout = Math.max(1, Math.min(request.timeout ?? 120000, 120000));
  const deadline = Date.now() + timeout;
  const abort = AbortSignal.any([
    signal,
    AbortSignal.timeout(timeout),
    ...(options.cancel ? [options.cancel] : []),
  ]);
  abort.throwIfAborted();
  const response = await fetch(server + '/api/loop/v1/device/mcp', {
    cache: 'no-store',
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([abort, AbortSignal.timeout(10000)]),
    headers: {
      'Content-Type': 'application/json',
      [auth.tokenType === 'apiKey' ? 'X-API-Key' : 'Oidc-Auth']: auth.token,
      ...(workspaceId && { 'X-Workspace-Id': workspaceId }),
    },
    body: JSON.stringify({
      ...proof,
      turnId: operationId,
      toolCallId: completion.toolCallId,
      deviceId,
    }),
  });
  if (!response.ok) throw new Error('Device MCP redemption rejected');
  const input = invocation.parse(await response.json());
  const roots = await trustedMcpRoots(input.params, {
    deviceId,
    serverUrl: server,
    userId: auth.userId,
    workspaceId,
  });
  const samePrincipal = () => {
    const live = getAuth();
    return !signal.aborted &&
      live?.token &&
      live.tokenType !== 'serviceToken' &&
      live.userId === auth.userId &&
      normalizeDeviceGatewayUrl(live.serverUrl) === server
      ? live
      : undefined;
  };
  const currentAuth = () => (abort.aborted ? undefined : samePrincipal());
  abort.throwIfAborted();
  if (!currentAuth()) throw new Error('Device MCP principal changed during redemption');
  let waiting = false;
  const timer = setTimeout(() => {
    if (!currentAuth()) return;
    waiting = true;
    client.sendToolCallResponse({
      requestId,
      result: { success: true, content: '', state: { completionWatch: true } },
    });
  }, 3000);
  try {
    const output = await executeDeviceMcpCall(
      {
        ...input,
        ...(roots && { roots }),
        singleDispatch: true,
        workspaceId,
        cancelOn: abort,
        timeout: Math.max(1, deadline - Date.now()),
      },
      currentAuth,
    );
    // No cancellation acknowledgement can prove that a write was undone.
    // Preserve a genuine late result on the original socket, never a local
    // abort exception or a response sent after re-authentication.
    if (
      !samePrincipal() ||
      (options.cancel?.aborted && !output.success && !output.toolReportedError)
    )
      return;
    const result =
      output.success && Buffer.byteLength(output.content) <= 256 * 1024
        ? { success: true, content: output.content }
        : { success: false, content: failureMessage(output) };
    if (waiting)
      await client.reportToolCallCompletion({
        operationId,
        toolCallId: completion.toolCallId,
        result,
      });
    else client.sendToolCallResponse({ requestId, result });
  } finally {
    clearTimeout(timer);
  }
}
