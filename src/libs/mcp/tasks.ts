import { randomUUID } from 'node:crypto';

import {
  type Client,
  isInputRequiredResult,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  specTypeSchemas,
  type Transport,
  withInputRequired,
} from '@modelcontextprotocol/client';
import {
  createSessionPortFromClient,
  DispatchError,
  type RawClientDispatch,
} from '@modelcontextprotocol/ext-tasks/client';
import type { JsonValue } from '@modelcontextprotocol/ext-tasks/core';
import {
  CallToolResultV2Schema,
  CancelTaskResultV2Schema,
  CreateTaskResultV2Schema,
  GetTaskResultV2Schema,
  InputRequiredCallToolResultV2Schema,
  UpdateTaskResultV2Schema,
} from '@modelcontextprotocol/ext-tasks/core/v2';

import type { McpDispatch } from './catalog';
import { type McpInteraction, McpSuspended, McpTaskExpired, type RemoteTask } from './continuation';
import type { ToolCallResult } from './types';

export const mcpTasksExtension = 'io.modelcontextprotocol/tasks';

const connectionLost = () => new SdkError(SdkErrorCode.ConnectionClosed, 'MCP task stream closed');

// @modelcontextprotocol/client validates ordinary tool calls before returning a
// result. The tasks extension needs its raw dispatch port to decode a task ID.
// This host owns one short-lived client, never shared with the session cache.
function taskDispatch(
  transport: Transport,
  dispatch: McpDispatch,
  session: AbortSignal,
): RawClientDispatch {
  return async (request, options) => {
    const id = randomUUID();
    const stream = new AbortController();
    const signal = AbortSignal.any([
      dispatch.signal,
      session,
      stream.signal,
      ...(options?.signal ? [options.signal] : []),
    ]);
    signal.throwIfAborted();
    const timer = setTimeout(
      () => stream.abort(new SdkError(SdkErrorCode.RequestTimeout, 'MCP task request timed out')),
      60_000,
    );
    const previous = transport.onmessage;
    let abort: () => void;
    try {
      return await new Promise<Awaited<ReturnType<RawClientDispatch>>>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        transport.onmessage = (message, extra) => {
          if ('id' in message && message.id === id && !('method' in message)) {
            if ('error' in message) reject(new Error('Remote MCP task request rejected.'));
            else resolve({ kind: 'result', result: message.result as JsonValue });
            return;
          }
          if (
            'method' in message &&
            message.method === 'notifications/progress' &&
            message.params?.progressToken === id &&
            typeof message.params.progress === 'number'
          ) {
            dispatch.onProgress?.({
              progress: message.params.progress,
              ...(typeof message.params.total === 'number' && { total: message.params.total }),
            });
            return;
          }
          previous?.(message, extra);
        };
        const { method, params } = request as { method: string; params: Record<string, JsonValue> };
        const meta = params._meta as Record<string, JsonValue>;
        void transport
          .send(
            {
              jsonrpc: '2.0',
              id,
              method,
              params: { ...params, _meta: { ...meta, progressToken: id } },
            },
            {
              onRequestStreamEnd: () => stream.abort(connectionLost()),
              requestSignal: signal,
            },
          )
          .catch(reject);
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort!);
      transport.onmessage = previous;
      stream.abort();
    }
  };
}

function completedResult(value: unknown): ToolCallResult {
  // The SDK union accepts input_required, and complete objects are open.
  // Neither an embedded challenge nor its private fields are tool output.
  const result = CallToolResultV2Schema.safeParse(value);
  if (
    !result.success ||
    result.data.resultType !== 'complete' ||
    ['inputRequests', 'inputResponses', 'requestState'].some((key) =>
      Object.hasOwn(result.data, key),
    )
  )
    throw new Error('Invalid completed MCP task result');
  return result.data as ToolCallResult;
}

async function elicitation(value: unknown) {
  const choice = await withInputRequired(specTypeSchemas.CallToolResult)['~standard'].validate(
    value,
  );
  if (!('value' in choice) || !isInputRequiredResult(choice.value))
    throw new Error('Invalid MCP input');
  return choice.value;
}

function isTransientRead(input: unknown) {
  const error = input instanceof DispatchError ? input.cause : input;
  if (SdkHttpError.isInstance(error)) return error.status === 429 || error.status >= 500;
  if (SdkError.isInstance(error))
    return (
      error.code === SdkErrorCode.RequestTimeout || error.code === SdkErrorCode.ConnectionClosed
    );
  if (
    error instanceof TypeError &&
    error.cause &&
    typeof error.cause === 'object' &&
    'code' in error.cause
  ) {
    return ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(
      String(error.cause.code),
    );
  }
  return false;
}

function taskTime(
  task: { createdAt: string; lastUpdatedAt: string; ttlMs: number | null },
  remote?: RemoteTask,
) {
  const updatedAt = Date.parse(task.lastUpdatedAt);
  const createdAt = Date.parse(task.createdAt);
  const expiresAt = deadline(task, remote);
  if (
    !Number.isFinite(updatedAt) ||
    updatedAt < createdAt ||
    (remote?.createdAt !== undefined && createdAt !== remote.createdAt) ||
    (remote?.updatedAt !== undefined && updatedAt < remote.updatedAt)
  )
    throw new Error('MCP task identity or time changed');
  if (expiresAt <= Date.now()) throw new McpTaskExpired();
  return { createdAt, updatedAt, expiresAt };
}
function deadline(task: { createdAt: string; ttlMs: number | null }, remote?: RemoteTask) {
  const created = Date.parse(task.createdAt);
  if (!Number.isFinite(created) || (task.ttlMs !== null && task.ttlMs < 0))
    throw new Error('Invalid MCP retention');
  return Math.min(
    remote?.expiresAt ?? Infinity,
    task.ttlMs === null ? Number.MAX_SAFE_INTEGER : Math.min(Date.now(), created) + task.ttlMs,
  );
}

export async function callWithTasks(
  client: Client,
  transport: Transport,
  binding: string,
  dispatch: McpDispatch & { interaction: McpInteraction },
  name: string,
  args: Record<string, JsonValue>,
): Promise<ToolCallResult> {
  const { interaction, signal } = dispatch;
  const { resume } = interaction;
  const remote = resume?.remote;
  const protocolVersion = client.getNegotiatedProtocolVersion();
  if (!protocolVersion || client.getProtocolEra() !== 'modern')
    throw new Error('Missing negotiated MCP task protocol');
  const session = new AbortController();
  const port = createSessionPortFromClient(client, binding, {
    rawDispatch: taskDispatch(transport, dispatch, session.signal),
    v2RequestFraming: {
      protocolVersion,
      clientInfo: { name: 'lobehub-mcp-client', version: '1.0.0' },
      clientCapabilities: { elicitation: { form: {}, url: {} } },
    },
  });
  const detach = port.onInvalidated(() => session.abort(connectionLost()));
  const request = async (method: string, params: Record<string, unknown>) => {
    const response = await port.dispatch({ method, params } as JsonValue, { signal });
    if (response.kind === 'error') throw new Error('MCP task unavailable');
    return response.result;
  };
  try {
    if (port.taskCapabilities.generation !== 'v2') throw new Error('MCP task negotiation changed');
    if (remote) {
      const { taskId } = remote;
      if (remote.expiresAt <= Date.now()) throw new McpTaskExpired();
      if (resume.cancel) {
        CancelTaskResultV2Schema.parse(await request('tasks/cancel', { taskId }));
        return { content: [], isError: true };
      }
      if (resume.continuation) {
        UpdateTaskResultV2Schema.parse(
          await request('tasks/update', {
            taskId,
            inputResponses: resume.continuation.inputResponses,
          }),
        );
        if (remote.expiresAt <= Date.now()) throw new McpTaskExpired();
      }
      if (remote.status === 'input_required' && !resume.continuation)
        throw new Error('Missing MCP task input');
      let raw;
      try {
        raw = await request('tasks/get', { taskId });
      } catch (error) {
        const failedReads = (remote.failedReads ?? 0) + 1;
        if (!isTransientRead(error) || failedReads > 5 || signal.aborted) throw error;
        // Only a read may retry. An accepted update has already consumed
        // its answers and must never be included in the next checkpoint.
        const intervalMs = Math.max(remote.intervalMs, Math.min(30_000, 500 * 2 ** failedReads));
        if (Date.now() + intervalMs >= remote.expiresAt) throw error;
        await interaction.suspend({
          binding,
          remote: { ...remote, status: 'working', failedReads, intervalMs },
        });
        throw new McpSuspended();
      }
      const task = GetTaskResultV2Schema.parse(raw);
      if (task.taskId !== taskId) throw new Error('MCP task ownership changed');
      const times = taskTime(task, remote);
      if (task.status === 'completed') return completedResult(task.result);
      if (task.status === 'failed' || task.status === 'cancelled')
        return {
          content: [{ type: 'text', text: 'Remote MCP task did not complete.' }],
          isError: true,
        };
      const checkpoint =
        task.status === 'input_required'
          ? {
              inputRequired: await elicitation({
                resultType: 'input_required',
                inputRequests: task.inputRequests,
              }),
              round: (remote.round ?? 0) + 1,
            }
          : undefined;
      await interaction.suspend({
        binding,
        checkpoint,
        remote: {
          taskId,
          ...times,
          intervalMs: task.pollIntervalMs ?? 1000,
          status: task.status,
          round: checkpoint?.round ?? remote.round,
        },
      });
    } else {
      if ((resume && !resume.continuation) || resume?.cancel) throw new Error('No resumable task');
      const result = await request('tools/call', {
        name,
        arguments: args,
        ...(resume?.continuation && {
          inputResponses: resume.continuation.inputResponses,
          ...(resume.continuation.inputRequired.requestState !== undefined && {
            requestState: resume.continuation.inputRequired.requestState,
          }),
        }),
      });
      const created = CreateTaskResultV2Schema.safeParse(result);
      if (created.success) {
        const task = created.data;
        if (!task.taskId || task.taskId.length > 1024) throw new Error('Invalid MCP task handle');
        await interaction.suspend({
          binding,
          remote: {
            taskId: task.taskId,
            ...taskTime(task),
            intervalMs: task.pollIntervalMs ?? 500,
            status: 'working',
            round: resume?.checkpoint?.round,
          },
        });
      } else {
        const input = InputRequiredCallToolResultV2Schema.safeParse(result);
        if (!input.success) return completedResult(result);
        await interaction.suspend({
          binding,
          checkpoint: {
            inputRequired: await elicitation(input.data),
            round: (resume?.checkpoint?.round ?? 0) + 1,
          },
        });
      }
    }
    throw new McpSuspended();
  } finally {
    detach();
    port[Symbol.dispose]();
  }
}
