import type {
  CheckpointConfig,
  TaskAutomationMode,
  TaskAutomationSnapshot,
  TaskDetailData,
  TaskExecutionConfig,
} from '@lobechat/types';
import { toTaskExecutionConfigPatch } from '@lobechat/types';
import type { Draft } from 'immer';

import { taskService } from '@/services/task';
import type { StoreSetter } from '@/store/types';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { OptimisticEngine } from '@/store/utils/optimisticEngine';
import { saveToast } from '@/store/utils/saveToast';

import type { TaskStore } from '../../store';
import {
  appendOptimisticPropertyActivity,
  buildOptimisticPropertyActivity,
} from '../detail/optimisticActivity';

// Slice of TaskStore that the OptimisticEngine for detail writes reads/writes.
// Keeping it narrow ensures `extractAffectedPaths` produces `taskDetailMap.<id>`
// keys so concurrent writes for the same task serialize, while writes for
// different tasks stay parallel.
interface TaskDetailWriteState {
  taskDetailMap: Record<string, TaskDetailData>;
}

// Default values applied when a task is switched into a mode for the first time
// — keeps the popover summary, the cron runtime and the persisted record in
// sync rather than leaving the task in a "mode enabled but unconfigured" state.
const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 600;
const DEFAULT_SCHEDULE_PATTERN = '0 9 * * *';
const resolveDefaultTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

type Setter = StoreSetter<TaskStore>;

/** The automation columns as the feed sees them, read off the cached detail. */
const snapshotAutomationFromDetail = (
  detail: TaskDetailData | undefined,
): TaskAutomationSnapshot | null =>
  detail?.automationMode
    ? {
        heartbeatInterval: detail.heartbeat?.interval ?? null,
        maxExecutions: detail.schedule?.maxExecutions ?? null,
        mode: detail.automationMode,
        schedulePattern: detail.schedule?.pattern ?? null,
        scheduleTimezone: detail.schedule?.timezone ?? null,
      }
    : null;

export const createTaskConfigSlice = (set: Setter, get: () => TaskStore, _api?: unknown) =>
  new TaskConfigSliceActionImpl(set, get, _api);

export class TaskConfigSliceActionImpl {
  readonly #get: () => TaskStore;
  readonly #set: Setter;
  // Lazily-initialized engine shared by every action that mutates a task's
  // `taskDetailMap` entry (setAutomationMode, updateSchedule, updateCheckpoint,
  // updateReview, updateVerifyConfig, updateTaskExecution, updateTaskModelConfig). Per-task path conflicts
  // serialize rapid edits for the same task while different tasks stay parallel.
  #detailWriteEngine?: OptimisticEngine<TaskDetailWriteState>;

  constructor(set: Setter, get: () => TaskStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  // `getState` exposes only the taskDetailMap slice so the engine's patches
  // refer to keys under it — needed for `extractAffectedPaths` to produce
  // `taskDetailMap.<id>` conflict keys.
  #getDetailWriteEngine = (): OptimisticEngine<TaskDetailWriteState> => {
    if (this.#detailWriteEngine) return this.#detailWriteEngine;
    this.#detailWriteEngine = new OptimisticEngine(
      {
        getState: () => ({ taskDetailMap: this.#get().taskDetailMap }),
        setState: (next) =>
          this.#set(next as Partial<TaskStore>, false, 'taskConfig/detailWriteEngine'),
      },
      { maxRetries: 0 },
    );
    return this.#detailWriteEngine;
  };

  /**
   * Commit one write to the task's `config` column.
   *
   * Every writer of that column goes through the detail-write engine so they
   * serialize per task on `taskDetailMap.<id>`. That matters because the server
   * merges the column with a read-modify-write (`TaskModel.updateTaskConfig`):
   * two in-flight writes can read the same snapshot and let the later one
   * silently drop the other's key — and the fields a user edits in one sitting
   * (model, run location, checkpoint) all live in that one column.
   *
   * The optimistic patch is applied synchronously and a failure replays exactly
   * its inverse, so there is deliberately NO refetch: a refresh is an async SWR
   * write that can land after the user's next edit and replace it. The writers
   * whose detail is derived server-side (review, verify) refetch INSIDE `mutate`,
   * which keeps that refresh serialized with the other writes too.
   *
   * Resolves on failure unless `rethrow` is set, for multi-step callers that
   * must abort when the write did not land.
   */
  #commitConfigWrite = async (
    id: string,
    write: {
      mutate: () => Promise<unknown>;
      name: string;
      onError: (error: unknown) => void | Promise<void>;
      optimistic: (draft: Draft<TaskDetailWriteState>) => void;
      rethrow?: boolean;
    },
  ): Promise<void> => {
    const engine = this.#getDetailWriteEngine();
    const tx = engine.createTransaction(`${write.name}(${id})`);
    tx.set(write.optimistic);
    tx.mutation = write.mutate;
    tx.onError = write.onError;

    this.#get().internal_setTaskSaveStatus(id, 'saving');
    try {
      await tx.commit();
      this.#get().internal_setTaskSaveStatus(id, 'saved');
    } catch (error) {
      // The engine already replayed the inverse patch and `onError` surfaced the
      // failure — never leave the write looking idle.
      this.#get().internal_setTaskSaveStatus(id, 'failed');
      if (write.rethrow) throw error;
    } finally {
      // The engine patches `taskDetailMap` directly; settle what is shown
      // (saved value, or the rollback) into the persisted detail.
      this.#get().internal_persistTaskDetail(id);
    }
  };

  /**
   * Refetch a task's detail from inside a serialized config write. Edits queued
   * behind this write (run location, model, checkpoint) have already applied
   * their optimistic patch but not reached the server, so the refetch predates
   * them; re-apply their patches on top, since none of them refetches when it
   * lands.
   */
  #refreshDetailKeepingQueuedEdits = async (id: string): Promise<void> => {
    await this.#get().internal_refreshTaskDetail(id);
    this.#getDetailWriteEngine().reapplyPending();
  };

  markBriefRead = async (briefId: string): Promise<void> => {
    await taskService.markBriefRead(briefId);
    const { activeTaskId, internal_refreshTaskDetail } = this.#get();
    if (activeTaskId) await internal_refreshTaskDetail(activeTaskId);
  };

  resolveBrief = async (
    briefId: string,
    opts?: { action?: string; comment?: string },
  ): Promise<void> => {
    await taskService.resolveBrief(briefId, opts);
    const { activeTaskId, internal_refreshTaskDetail } = this.#get();
    if (activeTaskId) await internal_refreshTaskDetail(activeTaskId);
  };

  runReview = async (id: string, params?: { content?: string; topicId?: string }) => {
    try {
      const result = await taskService.runReview(id, params);
      await this.#get().internal_refreshTaskDetail(id);
      return result;
    } catch (error) {
      console.error('[TaskStore] Failed to run review:', error);
      throw error;
    }
  };

  updateCheckpoint = async (id: string, checkpoint: CheckpointConfig): Promise<void> => {
    await this.#commitConfigWrite(id, {
      mutate: () => taskService.updateCheckpoint(id, checkpoint),
      name: 'updateCheckpoint',
      onError: (error) => {
        console.error('[TaskStore] Failed to update checkpoint:', error);
        saveToast(error, { retry: () => void this.#get().updateCheckpoint(id, checkpoint) });
      },
      optimistic: (draft) => {
        const target = draft.taskDetailMap[id];
        if (!target) return;
        target.checkpoint = checkpoint;
        // `config.checkpoint` is the same column the whole-config writers
        // (updateSchedule → task.update) spread back to the server; leaving it
        // stale would let the next schedule edit restore the old checkpoint.
        target.config = { ...target.config, checkpoint };
      },
    });
  };

  updateReview = async (
    id: string,
    review: Parameters<typeof taskService.updateReview>[0]['review'],
  ): Promise<void> => {
    // Same column as the run location / model / checkpoint writers, so it goes
    // through the same serialized path; the refetch stays inside the mutation
    // (the review detail is derived server-side) so it cannot land on top of a
    // later write's optimistic state.
    await this.#commitConfigWrite(id, {
      mutate: async () => {
        await taskService.updateReview({ id, review });
        await this.#refreshDetailKeepingQueuedEdits(id);
      },
      name: 'updateReview',
      onError: async (error) => {
        console.error('[TaskStore] Failed to update review:', error);
        await this.#get().internal_refreshTaskDetail(id);
      },
      optimistic: (draft) => {
        const target = draft.taskDetailMap[id];
        if (!target) return;
        target.config = { ...target.config, review };
      },
    });
  };

  updateVerifyConfig = async (
    id: string,
    verify: Parameters<typeof taskService.updateVerifyConfig>[0]['verify'],
  ): Promise<void> => {
    // Serialized with every other `config` writer — see `updateReview`.
    await this.#commitConfigWrite(id, {
      mutate: async () => {
        await taskService.updateVerifyConfig({ id, verify });
        await this.#refreshDetailKeepingQueuedEdits(id);
      },
      name: 'updateVerifyConfig',
      onError: async (error) => {
        console.error('[TaskStore] Failed to update verify config:', error);
        await this.#get().internal_refreshTaskDetail(id);
      },
      // The server applies `verify` as a per-key patch (`null` clears), which the
      // refetch reflects; the optimistic write only has to claim the task's slot
      // so this write queues behind — and ahead of — the other config writers.
      optimistic: (draft) => {
        const target = draft.taskDetailMap[id];
        if (!target) return;
        target.config = { ...target.config };
      },
      // Multi-step callers (e.g. acceptance removal) abort instead of proceeding
      // as if the config write landed.
      rethrow: true,
    });
  };

  // Safely merges model/provider into config via task.updateConfig without overwriting checkpoint/review.
  // `null` clears a key, so the next run snapshots the assignee agent's model again.
  updateTaskModelConfig = async (
    id: string,
    modelConfig: { model?: string | null; provider?: string | null },
    options?: { rethrow?: boolean },
  ): Promise<void> => {
    // Serialized with every other `config` writer, and with no refetch: switching
    // the model while picking a run location is the same column, and a late
    // refresh would replace the run-location chip's optimistic state.
    await this.#commitConfigWrite(id, {
      mutate: () => taskService.updateConfig(id, modelConfig),
      name: 'updateTaskModelConfig',
      onError: (error) => {
        console.error('[TaskStore] Failed to update task model config:', error);
        saveToast(error, { retry: () => void this.#get().updateTaskModelConfig(id, modelConfig) });
      },
      optimistic: (draft) => {
        const target = draft.taskDetailMap[id];
        if (!target) return;
        target.config = { ...target.config, ...modelConfig };
      },
      // Agent tools must report a write that did not land instead of claiming it.
      rethrow: options?.rethrow,
    });
  };

  /**
   * Set where this task's runs execute — a pinned device and/or a working
   * directory. `undefined` (or an axis set to `undefined`) returns that axis to
   * inheritance, so a task that pins nothing runs wherever its assignee agent
   * does.
   *
   * Written through `task.updateConfig`, which DEEP MERGES, and never through
   * `task.update`: that one replaces the whole `config` column and would take
   * model / brief / review / checkpoint down with it. `toTaskExecutionConfigPatch`
   * therefore writes every axis explicitly, `null` for a cleared one — under a
   * merge an omitted key keeps its previous value, which would leave the old
   * device or directory in place while the control reads "follow the agent".
   */
  updateTaskExecution = async (id: string, execution?: TaskExecutionConfig): Promise<void> => {
    const patch = toTaskExecutionConfigPatch(execution);

    // Every axis is written explicitly on every call, so two of these in flight
    // can put the previous selection back if the older one lands last — hence the
    // shared config-write path (`#commitConfigWrite`), same as the model and
    // checkpoint writers, which merge into the same column.
    await this.#commitConfigWrite(id, {
      mutate: () => taskService.updateConfig(id, { execution: patch }),
      name: 'updateTaskExecution',
      onError: (error) => {
        console.error('[TaskStore] Failed to update task execution:', error);
        saveToast(error, { retry: () => void this.#get().updateTaskExecution(id, execution) });
      },
      optimistic: (draft) => {
        const target = draft.taskDetailMap[id];
        if (!target) return;
        target.config = { ...target.config, execution: patch };
      },
    });
  };

  // Configure periodic execution interval (heartbeatInterval in seconds).
  // Whether automation runs is decided by automationMode (controlled separately by setAutomationMode).
  updatePeriodicInterval = async (id: string, interval: number | null): Promise<void> => {
    try {
      await taskService.update(id, { heartbeatInterval: interval ?? 0 });
      await this.#get().internal_refreshTaskDetail(id);
    } catch (error) {
      console.error('[TaskStore] Failed to update periodic interval:', error);
    }
  };

  // Switch between automation modes; null = disable automation. When entering a
  // mode that has never been configured, also persist the mode's defaults so the
  // popover summary, cron runtime and DB row stay aligned.
  setAutomationMode = async (id: string, mode: TaskAutomationMode | null): Promise<void> => {
    const detail = this.#get().taskDetailMap[id];

    const update: Parameters<typeof taskService.update>[1] = { automationMode: mode };
    if (mode === 'heartbeat' && !detail?.heartbeat?.interval) {
      update.heartbeatInterval = DEFAULT_HEARTBEAT_INTERVAL_SECONDS;
    }
    if (mode === 'schedule') {
      // The DB column defaults `scheduleTimezone` to 'UTC' on row creation, so a
      // missing `pattern` is the reliable signal that the user has never opened
      // the schedule form. Treat that case as first-time enable and override the
      // DB default with the user's local timezone.
      if (!detail?.schedule?.pattern) {
        update.schedulePattern = DEFAULT_SCHEDULE_PATTERN;
        update.scheduleTimezone = resolveDefaultTimezone();
      } else if (!detail?.schedule?.timezone) {
        update.scheduleTimezone = resolveDefaultTimezone();
      }
    }

    // Run through OptimisticEngine so concurrent toggles for the same task
    // serialize on the shared `taskDetailMap.<id>` patch path (preventing PUT
    // reordering on the wire) and a failure replays inverse patches to roll
    // the store back. Toggles on different tasks have disjoint paths and stay
    // parallel.
    //
    // The patch also mirrors every server-bound field locally, so no post-PUT
    // refresh is needed — refresh would be an async SWR write that could land
    // after the user's next click and clobber their latest state.
    const engine = this.#getDetailWriteEngine();
    const tx = engine.createTransaction(`setAutomationMode(${id})`);
    // The feed row for this change rides the same optimistic patch as the
    // fields themselves — there is deliberately no refetch here (see below),
    // so without it the row would only show up on the next unrelated refresh.
    const before = snapshotAutomationFromDetail(detail);
    const after: TaskAutomationSnapshot | null = mode
      ? {
          heartbeatInterval: update.heartbeatInterval ?? detail?.heartbeat?.interval ?? null,
          maxExecutions: detail?.schedule?.maxExecutions ?? null,
          mode,
          schedulePattern: update.schedulePattern ?? detail?.schedule?.pattern ?? null,
          scheduleTimezone: update.scheduleTimezone ?? detail?.schedule?.timezone ?? null,
        }
      : null;
    const userState = useUserStore.getState();
    const actorId = userProfileSelectors.userId(userState);
    const optimisticRow = buildOptimisticPropertyActivity({
      actor: actorId
        ? {
            avatar: userProfileSelectors.userAvatar(userState) || null,
            id: actorId,
            name: userProfileSelectors.displayUserName(userState) || null,
            type: 'user',
          }
        : undefined,
      change: { field: 'automation', from: before, to: after },
      now: new Date().toISOString(),
    });
    tx.set((draft) => {
      const target = draft.taskDetailMap[id];
      if (!target) return;
      target.automationMode = mode;
      target.activities = appendOptimisticPropertyActivity(target.activities ?? [], optimisticRow);
      if (update.heartbeatInterval !== undefined) {
        target.heartbeat ??= {};
        target.heartbeat.interval = update.heartbeatInterval;
      }
      if (update.schedulePattern !== undefined) {
        target.schedule ??= {};
        target.schedule.pattern = update.schedulePattern;
      }
      if (update.scheduleTimezone !== undefined) {
        target.schedule ??= {};
        target.schedule.timezone = update.scheduleTimezone;
      }
    });
    tx.mutation = async () => {
      await taskService.update(id, update);
    };

    try {
      await tx.commit();
    } catch (error) {
      // engine already rolled the optimistic patches back; just log.
      console.error('[TaskStore] Failed to update automation mode:', error);
    } finally {
      this.#get().internal_persistTaskDetail(id);
    }
  };

  // Configure schedule mode: cron pattern + IANA timezone are columns; maxExecutions
  // (null = unlimited / continuous) lives in `tasks.config.schedule` JSONB pocket.
  // Whether the schedule actually fires depends on automationMode === 'schedule'.
  updateSchedule = async (
    id: string,
    schedule: { maxExecutions: number | null; pattern: string; timezone: string },
  ): Promise<void> => {
    const existingConfig =
      (this.#get().taskDetailMap[id]?.config as Record<string, unknown> | undefined) ?? {};
    const existingScheduleConfig =
      (existingConfig.schedule as Record<string, unknown> | undefined) ?? {};
    const nextConfig = {
      ...existingConfig,
      schedule: { ...existingScheduleConfig, maxExecutions: schedule.maxExecutions },
    };

    // Share the engine + path (taskDetailMap.<id>) with setAutomationMode, so
    // rapid SchedulerForm edits (weekday toggles, frequency switches, time
    // picks) serialize against each other AND against mode toggles. No PUT
    // reordering on the wire; no stale post-write refresh that could land
    // after the user's next click.
    //
    // The optimistic patch mirrors every field this call sends to the server
    // (`config` JSONB shape + flat `schedule.{pattern,timezone}` for the
    // normalized store copy), so we don't need a follow-up refresh — that
    // refresh used to be the race source: an async SWR write that could
    // arrive after the user's next click and overwrite their input.
    const engine = this.#getDetailWriteEngine();
    const tx = engine.createTransaction(`updateSchedule(${id})`);
    // The server logs a pattern / timezone edit as an automation change when
    // the schedule is on; this path never refetches, so the feed row has to
    // ride the same patch (see setAutomationMode).
    const detail = this.#get().taskDetailMap[id];
    const before = snapshotAutomationFromDetail(detail);
    const after: TaskAutomationSnapshot | null = before
      ? {
          ...before,
          maxExecutions: schedule.maxExecutions,
          schedulePattern: schedule.pattern,
          scheduleTimezone: schedule.timezone,
        }
      : null;
    const userState = useUserStore.getState();
    const actorId = userProfileSelectors.userId(userState);
    const optimisticRow =
      before && JSON.stringify(before) !== JSON.stringify(after)
        ? buildOptimisticPropertyActivity({
            actor: actorId
              ? {
                  avatar: userProfileSelectors.userAvatar(userState) || null,
                  id: actorId,
                  name: userProfileSelectors.displayUserName(userState) || null,
                  type: 'user',
                }
              : undefined,
            change: { field: 'automation', from: before, to: after },
            now: new Date().toISOString(),
          })
        : undefined;
    tx.set((draft) => {
      const target = draft.taskDetailMap[id];
      if (!target) return;
      target.config = nextConfig;
      target.activities = appendOptimisticPropertyActivity(target.activities ?? [], optimisticRow);
      target.schedule = {
        ...target.schedule,
        maxExecutions: schedule.maxExecutions,
        pattern: schedule.pattern,
        timezone: schedule.timezone,
      };
    });
    tx.mutation = async () => {
      // Send only the key this edit owns, merged server-side under the row
      // lock: a whole-config snapshot from this tab can predate another tab's
      // or member's write (an execution pin, a model) and would erase it.
      await taskService.update(id, {
        configPatch: { schedule: { maxExecutions: schedule.maxExecutions } },
        schedulePattern: schedule.pattern,
        scheduleTimezone: schedule.timezone,
      });
    };

    try {
      await tx.commit();
    } catch (error) {
      // engine already rolled the optimistic patches back; just log.
      console.error('[TaskStore] Failed to update schedule:', error);
    } finally {
      this.#get().internal_persistTaskDetail(id);
    }
  };

  // Whether a successful scheduled run notifies the owner
  // (`config.schedule.notifyOnSuccess`; missing = on unless the task posts its
  // results to a Channel). Failures always notify,
  // so this only mutes the "completed" ping. Shares the detail write engine with
  // updateSchedule so a toggle never races a schedule edit on the same task.
  updateScheduleNotifyOnSuccess = async (id: string, enabled: boolean): Promise<void> => {
    const engine = this.#getDetailWriteEngine();
    const tx = engine.createTransaction(`updateScheduleNotifyOnSuccess(${id})`);
    tx.set((draft) => {
      const target = draft.taskDetailMap[id];
      if (!target) return;
      const config = (target.config ?? {}) as Record<string, unknown>;
      const scheduleConfig = (config.schedule as Record<string, unknown> | undefined) ?? {};
      target.config = { ...config, schedule: { ...scheduleConfig, notifyOnSuccess: enabled } };
      target.schedule = { ...target.schedule, notifyOnSuccess: enabled };
    });
    tx.mutation = async () => {
      // Only the key this toggle owns, merged server-side (see updateSchedule).
      await taskService.update(id, { configPatch: { schedule: { notifyOnSuccess: enabled } } });
    };

    try {
      await tx.commit();
    } catch (error) {
      // engine already rolled the optimistic patches back; just log.
      console.error('[TaskStore] Failed to update schedule notification:', error);
    } finally {
      this.#get().internal_persistTaskDetail(id);
    }
  };
}

export type TaskConfigSliceAction = Pick<
  TaskConfigSliceActionImpl,
  keyof TaskConfigSliceActionImpl
>;
