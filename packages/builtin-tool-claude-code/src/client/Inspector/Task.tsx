'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ClaudeCodeApiName,
  type TaskCreateArgs,
  type TaskListArgs,
  type TaskUpdateArgs,
} from '../../types';

/**
 * Items shape the CC adapter emits on `pluginState.todos` — normalized
 * `todo|processing|completed` alphabet. Mirrors `StepContextTodos` from
 * `@lobechat/types` but inlined to keep this package light.
 *
 * `id` is optional: legacy TodoWrite-derived snapshots are positional and
 * have no stable id, while the Task* tools (CC 2.1.143+) populate it with
 * the CC-server-assigned numeric id so per-call inspectors can look up
 * subject text by `args.taskId`.
 */
interface TaskPluginStateItem {
  id?: string;
  status: 'todo' | 'processing' | 'completed';
  text: string;
}

interface TaskPluginState {
  todos?: {
    items?: TaskPluginStateItem[];
    updatedAt?: string;
  };
}

interface TaskStats {
  completed: number;
  inProgress?: TaskPluginStateItem;
  total: number;
}

const computeStats = (items: TaskPluginStateItem[]): TaskStats => ({
  completed: items.filter((item) => item.status === 'completed').length,
  inProgress: items.find((item) => item.status === 'processing'),
  total: items.length,
});

type TaskInspectorArgs = TaskCreateArgs | TaskUpdateArgs | TaskListArgs;

/**
 * Unified inspector for CC 2.1.143+ task tools (TaskCreate / TaskUpdate /
 * TaskList). Reads the **adapter-synthesized** `pluginState.todos` snapshot —
 * not per-call args — because each individual TaskCreate / TaskUpdate carries
 * only a delta. The full list is only knowable after `applyTaskToolResult`
 * folds the delta into the running accumulator and emits a fresh snapshot
 * (see `claudeCode.ts:applyTaskToolResult`).
 *
 * Per-tool overrides for the row:
 *  - TaskCreate: the per-call action is "added one task" — the cumulative
 *    `0/3` after three creates would bury the actual new-task signal. Always
 *    name the new task from args, regardless of pluginState. Render-side, TaskCreate is also
 *    deliberately NOT registered in `ClaudeCodeRenders` — the row carries
 *    the meaningful info; the default tool card handles args / result.
 *  - TaskUpdate / TaskList: the cumulative aggregate IS the meaningful
 *    signal (status flipped to completed = progress, list = snapshot), so
 *    keep the label + current step + count that matches
 *    {@link TodoWriteInspector}.
 *
 * Streaming / loading fallbacks read args:
 *  - TaskUpdate → "Updating task #N"
 *  - TaskList   → "Listing tasks"
 */
export const TaskInspector = memo<BuiltinInspectorProps<TaskInspectorArgs, TaskPluginState>>(
  ({ apiName, args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const items = pluginState?.todos?.items ?? [];
    const stats = useMemo(() => computeStats(items), [items]);
    const allDone = stats.total > 0 && stats.completed === stats.total;
    const progress = stats.total > 0 && `${stats.completed}/${stats.total}`;

    // TaskCreate: the subject is the task being added, not the accumulated
    // count, so the per-row signal stays sharp; the trailing `completed/total`
    // makes the accumulation visible across rows.
    // Verb flips to past tense once the call finishes — the row persists
    // in chat history and "Creating task" frozen on a settled row reads as
    // if it's still running (see ui.md principle 4).
    if (apiName === ClaudeCodeApiName.TaskCreate) {
      const subject = ((args || partialArgs) as TaskCreateArgs | undefined)?.subject;
      const inFlight = isArgumentsStreaming || isLoading;
      const label = t(
        inFlight
          ? 'builtins.lobe-claude-code.task.create.loading'
          : 'builtins.lobe-claude-code.task.create.completed',
      );
      return <InspectorRow active={inFlight} meta={progress} subject={subject} title={label} />;
    }

    // TaskUpdate with a `status` flip: the per-call signal IS that status
    // change ("Completed: Read hosts"), which the aggregate `Todos x/y`
    // buries. Resolve subject from pluginState by id (CC adapter emits id on
    // every Task* synthesis, see `synthesizeTaskPluginState`); `args.subject`
    // is the resume-gap fallback when the snapshot hasn't been built yet.
    // Cryptic `#N` is intentionally NOT user-facing — fall back to the bare
    // verb if subject is missing (rare; happens before first pluginState).
    // TaskUpdate without `status` (metadata-only edit) falls through to the
    // aggregate path — no single-word verb describes those.
    if (apiName === ClaudeCodeApiName.TaskUpdate) {
      const updateArgs = (args || partialArgs) as TaskUpdateArgs | undefined;
      const status = updateArgs?.status;
      if (status) {
        const taskId = updateArgs?.taskId;
        const subject =
          (taskId ? items.find((item) => item.id === taskId)?.text : undefined) ??
          updateArgs?.subject;
        const verb =
          status === 'deleted'
            ? t('builtins.lobe-claude-code.task.updateDeleted')
            : status === 'completed'
              ? t('builtins.lobe-claude-code.task.updateCompleted')
              : status === 'in_progress'
                ? t('builtins.lobe-claude-code.task.updateInProgress')
                : t('builtins.lobe-claude-code.task.updatePending');
        return (
          <InspectorRow
            active={isArgumentsStreaming || isLoading}
            meta={progress}
            subject={subject}
            title={verb}
          />
        );
      }

      // Subject-only edit (rename / initial subject set, no status flip): the
      // per-call signal IS the new subject — surface it like the status branch
      // does, otherwise we fall through to the aggregate "Todos x/y"
      // which buries the per-row signal. Args wins over the pluginState
      // snapshot since this call IS the new value being set.
      const taskId = updateArgs?.taskId;
      const subject =
        updateArgs?.subject ??
        (taskId ? items.find((item) => item.id === taskId)?.text : undefined);
      if (subject) {
        const inFlight = isArgumentsStreaming || isLoading;
        const verb = t(
          inFlight
            ? 'builtins.lobe-claude-code.task.updateSubject.loading'
            : 'builtins.lobe-claude-code.task.updateSubject.completed',
        );
        return <InspectorRow active={inFlight} meta={progress} subject={subject} title={verb} />;
      }
    }

    // No pluginState yet (args streaming or tool_use → tool_result gap):
    // fall back to a per-tool descriptive label sourced from args. Matches
    // TodoWriteInspector's `isArgumentsStreaming && stats.total === 0` branch.
    if (stats.total === 0) {
      const resolvedArgs = (args || partialArgs) as TaskInspectorArgs | undefined;
      const inFlight = isArgumentsStreaming || isLoading;
      const fallback = (() => {
        if (apiName === ClaudeCodeApiName.TaskUpdate) {
          const taskId = (resolvedArgs as TaskUpdateArgs | undefined)?.taskId;
          if (!taskId) return t('builtins.lobe-claude-code.todoWrite.todos');
          return t(
            inFlight
              ? 'builtins.lobe-claude-code.task.update.loading'
              : 'builtins.lobe-claude-code.task.update.completed',
            { taskId },
          );
        }
        return t(
          inFlight
            ? 'builtins.lobe-claude-code.task.list.loading'
            : 'builtins.lobe-claude-code.task.list.completed',
        );
      })();
      return <InspectorRow active={inFlight} title={fallback} />;
    }

    const label = stats.inProgress
      ? t('builtins.lobe-claude-code.todoWrite.currentStep')
      : allDone
        ? t('builtins.lobe-claude-code.todoWrite.allDone')
        : t('builtins.lobe-claude-code.todoWrite.todos');

    return (
      <InspectorRow
        active={isLoading}
        meta={!allDone && progress}
        subject={stats.inProgress?.text}
        title={label}
      />
    );
  },
);

TaskInspector.displayName = 'ClaudeCodeTaskInspector';
