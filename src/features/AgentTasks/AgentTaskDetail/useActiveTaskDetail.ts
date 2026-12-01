import { useLayoutEffect, useState } from 'react';

import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { useAgentStore } from '@/store/agent';
import { useTaskStore } from '@/store/task';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

interface ActiveTaskDetailState {
  /** A transient fetch failure (network / 500) with no cached detail — distinct from a resolved not-found. Render a reload state, not a 404. */
  error?: unknown;
  /**
   * Hard loading gate: the first task snapshot isn't ready yet, or this
   * surface has not claimed the active task yet (before paint). The assignee
   * agent's config does not hold it — the parts that read that config wait for
   * it on their own (`useAssigneeConfigResolving`).
   */
  isInitialLoading: boolean;
  /** The task fetch settled with a *resolved* not-found (deleted / never existed) and there is no cached detail. */
  isNotFound: boolean;
  /** Retry the task fetch — wired to the error state's Reload. */
  onRetry: () => void;
}

/**
 * Whether the assignee agent's config (model / heterogeneous runtime) is still
 * on its way. Parts of the detail that render from it show a placeholder until
 * it lands instead of rendering another agent's config first.
 *
 * Shares the request `useActiveTaskDetail` starts (same replica sync key). It
 * waits only while that fetch is genuinely in flight and nothing is cached:
 * a settled fetch that resolves to `null` — the assignee was deleted or moved
 * to another workspace, so the ownership-scoped query returns null *without*
 * erroring — leaves `isLoading=false` and no error, releasing the wait instead
 * of holding out for a config that will never land in the map.
 */
export const useAssigneeConfigResolving = (assigneeAgentId?: string | null): boolean => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const useHydrateAgentConfig = useAgentStore((s) => s.useHydrateAgentConfig);
  const assigneeInMap = useAgentStore((s) => !!(assigneeAgentId && s.agentMap[assigneeAgentId]));
  const { isLoading } = useHydrateAgentConfig(isLogin, assigneeAgentId ?? '');

  return !!assigneeAgentId && isLogin === true && !assigneeInMap && isLoading;
};

/**
 * Shared task-detail data wiring for every surface that shows a single task
 * (the full `/task/[tid]` page and the chat-side Portal). Owns `activeTaskId`
 * while mounted, drives the polling task fetch, and front-loads the assignee
 * agent's config into the agent store so model / heterogeneous-runtime reads
 * resolve against the *assignee* — not whatever agent happens to be active in
 * the surrounding chat. Returning only loading/not-found flags keeps each
 * surface free to own its own chrome.
 */
export const useActiveTaskDetail = (taskId?: string): ActiveTaskDetailState => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const claimActiveTask = useTaskStore((s) => s.claimActiveTask);
  const useFetchTaskDetail = useTaskStore((s) => s.useFetchTaskDetail);
  const useHydrateAgentConfig = useAgentStore((s) => s.useHydrateAgentConfig);

  const hasTaskDetail = useTaskStore((s) =>
    taskId ? !!s.taskDetailMap[s.taskRefIndex?.[taskId] ?? taskId] : false,
  );
  // The assignee comes from the loaded task detail, so this stays undefined
  // until the first snapshot (persisted or fetched) is in — which is exactly
  // when its hydration kicks in.
  const assigneeAgentId = useTaskStore((s) =>
    taskId
      ? (s.taskDetailMap[s.taskRefIndex?.[taskId] ?? taskId]?.agentId ?? undefined)
      : undefined,
  );

  // A claim, not a plain set: a task opened beside this surface (the Portal)
  // takes over the active task, and closing it must hand it back here rather
  // than clear it — this effect does not re-run, so a cleared id would leave
  // the page rendering an empty task under the right breadcrumb.
  //
  // Claimed in a layout effect, and the body held until this surface's claim
  // is in: a cached detail is ready on the first render, while the sections
  // read the global active task — mounting them before the claim would paint
  // (and run effects for) the previously active task under the new URL.
  const [claimedTaskId, setClaimedTaskId] = useState<string>();
  useLayoutEffect(() => {
    if (!taskId) return;
    const release = claimActiveTask(taskId);
    setClaimedTaskId(taskId);
    return release;
  }, [taskId, claimActiveTask]);

  // `fetchTaskDetail` throws on a missing task, so `error` is the definitive
  // "settled and absent" signal — using it (instead of `!isLoading`) avoids the
  // first-paint flash where no fetch has run yet but the cache is still empty.
  const { error: taskError, mutate } = useFetchTaskDetail(taskId);

  // Hydrate-only (never touches `activeAgentId`); no-ops on an empty id, so it
  // simply activates once the assignee is known from the task detail. Started
  // here, at the surface root, so it runs in parallel with the page rendering.
  useHydrateAgentConfig(isLogin, assigneeAgentId ?? '');

  if (!taskId) return { isInitialLoading: false, isNotFound: false, onRetry: () => {} };

  // Split the single `error` signal: `fetchTaskDetail` tags a *resolved*
  // not-found with `code: 'TASK_NOT_FOUND'`, while a network / 500 rejection
  // carries an HTTP status instead. Only the former is a real 404 (a dead-end);
  // a transient failure must offer Reload, not tell the user the task was deleted.
  const settledWithoutDetail = !!taskError && !hasTaskDetail;
  const isResolvedNotFound = normalizeAsyncError(taskError).code === 'TASK_NOT_FOUND';
  const isNotFound = settledWithoutDetail && isResolvedNotFound;
  const fetchError = settledWithoutDetail && !isResolvedNotFound ? taskError : undefined;
  // Anything that isn't "we have the detail", "confirmed gone", or "errored" is
  // still resolving — keep the skeleton up instead of flashing empty/404.
  const isTaskResolving = !hasTaskDetail && !settledWithoutDetail;

  return {
    error: fetchError,
    isInitialLoading: isTaskResolving || claimedTaskId !== taskId,
    isNotFound,
    onRetry: () => mutate(),
  };
};
