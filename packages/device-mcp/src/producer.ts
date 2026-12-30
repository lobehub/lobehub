import { createHash } from 'node:crypto';

import { mcpInvocationKey } from '@lobechat/mcp-elicitation/transport';
import type {
  McpElicitationCall,
  McpElicitationCheckpoint,
  McpElicitationHost,
  McpElicitationRequest,
  McpElicitationResponse,
} from '@lobechat/mcp-elicitation/types';
import { safeParseJSON } from '@lobechat/utils/safeParseJSON';

import type { McpInvocationRegistry } from './invocationRegistry';
import { serializeMcpClientParams } from './sessionGuards';
import type { MCPClientParams } from './types';

type Identity = McpElicitationCall['identity'];

/**
 * The server procedures a device host calls for an interactive MCP call, as
 * the server's `mcpElicitation` router serves them: `beginProducer` claims the
 * invocation for this device, `legacyRequest` shows one question in the
 * conversation and waits for the person's answer. Each host supplies its own
 * authenticated transport (desktop main: `fetch` with its login; `lh connect`:
 * its tRPC client).
 */
export interface McpProducerServer {
  beginProducer: (
    input: {
      deadline: number;
      delegation?: string;
      fingerprint: string;
      identity: Identity;
      producerId: string;
    },
    signal: AbortSignal,
  ) => Promise<{ claimed?: boolean; initiatorUserId?: string }>;
  requestInput: (
    input: {
      checkpoint?: McpElicitationCheckpoint;
      deadline: number;
      delegation?: string;
      identity: Identity;
      request: McpElicitationRequest;
    },
    signal: AbortSignal,
  ) => Promise<McpElicitationResponse>;
}

/** The parameters one invocation runs with: a replay with other parameters is refused. */
export const mcpInvocationFingerprint = (
  params: MCPClientParams,
  toolName: string,
  rawArgs: unknown,
) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        serializeMcpClientParams(params),
        toolName,
        typeof rawArgs === 'string' ? safeParseJSON(rawArgs) : rawArgs,
      ]),
    )
    .digest('hex');

/**
 * The elicitation host of one interactive call: each question the MCP server
 * asks is shown in the conversation that made the call, and the person's
 * answer goes back to the server. Questions of one call are asked one at a
 * time, in order (`McpElicitationClient`).
 *
 * `cancelOn` ends a pending or later question with `cancel` without failing
 * the call, e.g. when the device connection that must deliver the call's
 * result is lost. The withdrawn question leaves the conversation.
 */
export function createProducerElicitationHost(
  call: McpElicitationCall,
  server: Pick<McpProducerServer, 'requestInput'>,
  { cancelOn }: { cancelOn?: AbortSignal } = {},
): McpElicitationHost {
  return {
    request: async (request, { signal, checkpoint }) => {
      if (cancelOn?.aborted) return { action: 'cancel' };
      try {
        return await server.requestInput(
          {
            checkpoint,
            deadline: call.deadline,
            delegation: call.delegation,
            identity: call.identity,
            request,
          },
          cancelOn ? AbortSignal.any([signal, cancelOn]) : signal,
        );
      } catch (error) {
        if (cancelOn?.aborted) return { action: 'cancel' };
        throw error;
      }
    },
  };
}

export const MCP_PRODUCER_CONFLICT_MESSAGE =
  'The original MCP invocation is already owned by another producer. Its outcome is unknown; it was not repeated.';

interface ProducedResult {
  content: string;
  state: unknown;
  success: boolean;
}

/**
 * Run an interactive MCP call the server dispatched to this device: claim the
 * invocation for this producer, then run it once. A redelivery of the same call
 * attaches to the run already under way; one with other parameters, or a call
 * another producer owns, is refused without running.
 *
 * `onSettled` receives the result, or a failure result when the call throws,
 * e.g. to relay it to the server when no caller waits for it.
 */
export async function runProducedMcpCall<T extends ProducedResult>({
  call,
  execute,
  fingerprint,
  invocations,
  onSettled,
  producerId,
  scope,
  server,
}: {
  call: McpElicitationCall;
  execute: () => Promise<T>;
  fingerprint: string;
  invocations: McpInvocationRegistry;
  /** `key` identifies the invocation for this producer, e.g. to deduplicate a relay. */
  onSettled?: (result: ProducedResult, key: string) => void;
  producerId: string;
  /** Keeps invocations of different servers apart in one registry, e.g. the server URL. */
  scope: string;
  server: Pick<McpProducerServer, 'beginProducer'>;
}): Promise<T> {
  const claim = await server.beginProducer(
    {
      deadline: call.deadline,
      delegation: call.delegation,
      fingerprint,
      identity: call.identity,
      producerId,
    },
    AbortSignal.timeout(Math.max(1, Math.min(15_000, call.deadline - Date.now()))),
  );
  if (!claim.claimed || !claim.initiatorUserId) throw new Error(MCP_PRODUCER_CONFLICT_MESSAGE);
  const key = JSON.stringify([
    scope,
    mcpInvocationKey({
      ...call.identity,
      userId: claim.initiatorUserId,
      workspaceId: call.workspaceId,
    }),
  ]);
  const result = await invocations.run(key, fingerprint, call.deadline, async () => {
    try {
      return await execute();
    } catch (error) {
      onSettled?.(
        {
          content: error instanceof Error ? error.message : 'MCP tool failed',
          state: {},
          success: false,
        },
        key,
      );
      throw error;
    }
  });
  onSettled?.(result, key);
  return result;
}
