import type { BuiltinToolContext, BuiltinToolResult } from '@lobechat/types';
import debug from 'debug';

import { taskService } from '@/services/task';
import { getTaskStoreState } from '@/store/task';
import { isTrpcErrorCode } from '@/utils/trpcError';

import type { RunTasksItemResult } from '../../types';

const log = debug('lobe-task:executor');

export const runTask = async (
  params: {
    continueTopicId?: string;
    identifier?: string;
    model?: string;
    prompt?: string;
    provider?: string;
  },
  ctx?: BuiltinToolContext,
): Promise<BuiltinToolResult> => {
  const identifier = params.identifier?.trim() || ctx?.taskId || undefined;
  if (!identifier) {
    return {
      content: 'No task identifier provided.',
      error: { message: 'identifier is required', type: 'MissingIdentifier' },
      success: false,
    };
  }

  try {
    log('[TaskExecutor] runTask - identifier:', identifier);
    const target = (await taskService.find(identifier)).data;
    const result = await taskService.run(target.id, {
      continueTopicId: params.continueTopicId,
      model: params.model,
      prompt: params.prompt,
      provider: params.provider,
    });

    const store = getTaskStoreState();
    await Promise.all([store.internal_refreshTaskDetail(identifier), store.refreshTaskList()]);

    if ('queued' in result) {
      return {
        content: `Task ${target.identifier} (id: ${target.id}) is queued: every concurrent run slot is taken. It starts on its own once one is free; do not run it again.`,
        state: { identifier: target.identifier, queued: true, success: true, taskId: target.id },
        success: true,
      };
    }

    const topicId = (result as { topicId?: string } | undefined)?.topicId;
    const operationId = (result as { operationId?: string } | undefined)?.operationId;

    const lines = [`Task ${target.identifier} (id: ${target.id}) started.`];
    if (topicId) lines.push(`  Topic: ${topicId}`);
    if (operationId) lines.push(`  Operation: ${operationId}`);

    return {
      content: lines.join('\n'),
      state: {
        identifier: target.identifier,
        taskId: target.id,
        operationId,
        success: true,
        topicId,
      },
      success: true,
    };
  } catch (error) {
    log('[TaskExecutor] runTask - error:', error);
    const message = error instanceof Error ? error.message : 'Failed to run task';
    return {
      content: `Failed to run task ${identifier}: ${message}`,
      error: { message, type: 'RunTaskFailed' },
      success: false,
    };
  }
};

export const runTasks = async (params: {
  identifiers: string[];
  model?: string;
  provider?: string;
}): Promise<BuiltinToolResult> => {
  const identifiers = Array.isArray(params.identifiers)
    ? params.identifiers.filter((id): id is string => typeof id === 'string' && !!id.trim())
    : [];

  if (identifiers.length === 0) {
    return {
      content: 'No task identifiers provided.',
      error: { message: 'identifiers array is empty', type: 'EmptyBatch' },
      success: false,
    };
  }

  log('[TaskExecutor] runTasks - count:', identifiers.length);

  const results: RunTasksItemResult[] = [];

  const byId = new Map<string, { id: string; identifier: string; refs: string[] }>();
  for (const ref of identifiers) {
    try {
      const { data: task } = await taskService.find(ref);
      const group = byId.get(task.id) ?? { id: task.id, identifier: task.identifier, refs: [] };
      group.refs.push(ref);
      byId.set(task.id, group);
    } catch (error) {
      if (isTrpcErrorCode(error, 'BAD_REQUEST')) {
        const message = error instanceof Error ? error.message : 'Invalid task reference';
        return {
          content: message,
          error: { message, type: 'InvalidTaskReference' },
          success: false,
        };
      }
      results.push({
        identifier: ref,
        refs: [ref],
        error: error instanceof Error ? error.message : 'Task not found',
        success: false,
      });
    }
  }
  for (const task of byId.values()) {
    try {
      const result = await (params.model || params.provider
        ? taskService.run(task.id, { model: params.model, provider: params.provider })
        : taskService.run(task.id));
      results.push({
        identifier: task.identifier,
        taskId: task.id,
        refs: task.refs,
        ...('queued' in result
          ? { queued: true }
          : { operationId: result.operationId, topicId: result.topicId }),
        success: true,
      });
    } catch (error) {
      results.push({
        identifier: task.identifier,
        taskId: task.id,
        refs: task.refs,
        error: error instanceof Error ? error.message : 'Unknown error',
        success: false,
      });
    }
  }

  try {
    await getTaskStoreState().refreshTaskList();
  } catch {
    // ignore refresh errors — they don't change the executor result
  }

  const succeeded = results.filter((r) => r.success).length;
  const failed = results.length - succeeded;
  const header =
    failed === 0
      ? `Started ${succeeded} task${succeeded === 1 ? '' : 's'}:`
      : `Started ${succeeded}/${results.length} tasks (${failed} failed):`;

  return {
    content: [
      header,
      ...results.map((result) => {
        const label = result.taskId
          ? `${result.identifier} (id: ${result.taskId})`
          : result.identifier;
        return `${label} — ${result.success ? (result.queued ? 'queued, starts once a run slot is free' : 'started') : `failed: ${result.error}`}`;
      }),
    ].join('\n'),
    state: { failed, results, succeeded },
    success: failed === 0,
  };
};
