import type { TaskDetailData } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { TaskStoreState } from '../initialState';
import { initialState } from '../initialState';
import { taskDetailSelectors } from './detailSelectors';

const mockDetail: TaskDetailData = {
  agentId: 'agt_1',
  checkpoint: { onAgentRequest: true },
  config: { model: 'gpt-4o', provider: 'openai' },
  dependencies: [{ dependsOn: 'T-2', type: 'blocks' }],
  description: 'A test task',
  error: null,
  heartbeat: { interval: 300, timeout: null },
  identifier: 'T-1',
  instruction: 'Do something',
  name: 'Test Task',
  parent: { agentId: 'agt_parent', identifier: 'T-0', name: 'Parent' },
  priority: 2,
  status: 'running',
  subtasks: [{ identifier: 'T-1-1', name: 'Sub', status: 'backlog' }],
  topicCount: 3,
  workspace: [],
};

const createState = (overrides: Partial<TaskStoreState> = {}): TaskStoreState => ({
  ...initialState,
  ...overrides,
});

describe('taskDetailSelectors', () => {
  describe('activeTaskDetail', () => {
    it('should return undefined when no active task', () => {
      const state = createState();
      expect(taskDetailSelectors.activeTaskDetail(state)).toBeUndefined();
    });

    it('should return detail from map when activeTaskId is set', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': mockDetail },
      });
      expect(taskDetailSelectors.activeTaskDetail(state)).toEqual(mockDetail);
    });
  });

  describe('field selectors', () => {
    const state = createState({
      activeTaskId: 'T-1',
      taskDetailMap: { 'T-1': mockDetail },
      taskInstructionRevisionMap: { 'T-1': 3 },
    });

    it('should return activeTaskName', () => {
      expect(taskDetailSelectors.activeTaskName(state)).toBe('Test Task');
    });

    it('should return activeTaskStatus', () => {
      expect(taskDetailSelectors.activeTaskStatus(state)).toBe('running');
    });

    it('should return activeTaskProjectId', () => {
      const withProject = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { identifier: 'T-1', projectId: 'p1' } as TaskDetailData },
      });
      expect(taskDetailSelectors.activeTaskProjectId(withProject)).toBe('p1');
    });

    it('should return no project when the detail has none or is missing', () => {
      expect(taskDetailSelectors.activeTaskProjectId(state)).toBeNull();
      expect(taskDetailSelectors.activeTaskProjectId(createState())).toBeNull();
    });

    it('should return activeTaskPriority', () => {
      expect(taskDetailSelectors.activeTaskPriority(state)).toBe(2);
    });

    it('should return default priority when no detail', () => {
      expect(taskDetailSelectors.activeTaskPriority(createState())).toBe(0);
    });

    it('should return activeTaskInstruction', () => {
      expect(taskDetailSelectors.activeTaskInstruction(state)).toBe('Do something');
    });

    it('should return the active task instruction revision', () => {
      expect(taskDetailSelectors.activeTaskInstructionRevision(state)).toBe(3);
      expect(taskDetailSelectors.activeTaskInstructionRevision(createState())).toBe(0);
    });

    it('should return activeTaskAgentId', () => {
      expect(taskDetailSelectors.activeTaskAgentId(state)).toBe('agt_1');
    });

    it('should return activeTaskModel', () => {
      expect(taskDetailSelectors.activeTaskModel(state)).toBe('gpt-4o');
    });

    it('should return activeTaskProvider', () => {
      expect(taskDetailSelectors.activeTaskProvider(state)).toBe('openai');
    });

    it('should return undefined model/provider when no config', () => {
      const noConfigState = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, config: undefined } },
      });
      expect(taskDetailSelectors.activeTaskModel(noConfigState)).toBeUndefined();
      expect(taskDetailSelectors.activeTaskProvider(noConfigState)).toBeUndefined();
    });

    it('should return activeTaskPeriodicInterval from heartbeat', () => {
      expect(taskDetailSelectors.activeTaskPeriodicInterval(state)).toBe(300);
    });

    it('should return 0 for periodicInterval when no heartbeat', () => {
      const noHbState = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, heartbeat: undefined } },
      });
      expect(taskDetailSelectors.activeTaskPeriodicInterval(noHbState)).toBe(0);
    });

    it('should return activeTaskSubtasks', () => {
      expect(taskDetailSelectors.activeTaskSubtasks(state)).toHaveLength(1);
    });

    it('counts subtasks at every depth', () => {
      const nested = createState({
        activeTaskId: 'T-1',
        taskDetailMap: {
          'T-1': {
            ...mockDetail,
            subtasks: [
              {
                children: [
                  {
                    children: [{ identifier: 'T-4', status: 'backlog' }],
                    identifier: 'T-3',
                    status: 'backlog',
                  },
                ],
                identifier: 'T-2',
                status: 'backlog',
              },
              { identifier: 'T-5', status: 'backlog' },
            ],
          },
        },
      });
      expect(taskDetailSelectors.activeTaskSubtaskCount(nested)).toBe(4);
      expect(taskDetailSelectors.activeTaskSubtaskCount(createState())).toBe(0);
    });

    it('should return empty array when no subtasks', () => {
      expect(taskDetailSelectors.activeTaskSubtasks(createState())).toEqual([]);
    });

    it('should return activeTaskParent', () => {
      expect(taskDetailSelectors.activeTaskParent(state)?.identifier).toBe('T-0');
      expect(taskDetailSelectors.activeTaskParent(state)?.agentId).toBe('agt_parent');
    });

    it('should return activeTaskTopicCount', () => {
      expect(taskDetailSelectors.activeTaskTopicCount(state)).toBe(3);
    });
  });

  describe('canRunActiveTask', () => {
    it('should return true for backlog task with agentId', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'backlog' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(true);
    });

    it('should return true for paused task with agentId', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'paused' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(true);
    });

    it('should return true for failed task with agentId', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'failed' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(true);
    });

    it('should return false for running task', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'running' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(false);
    });

    it('should return true when no agentId is assigned yet', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, agentId: null, status: 'backlog' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(true);
    });

    it('should return false for scheduled task (automation owns the next run)', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'scheduled' } },
      });
      expect(taskDetailSelectors.canRunActiveTask(state)).toBe(false);
    });
  });

  describe('canPauseActiveTask', () => {
    it('should return true for running task', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'running' } },
      });
      expect(taskDetailSelectors.canPauseActiveTask(state)).toBe(true);
    });

    it('should return false for non-running task', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'paused' } },
      });
      expect(taskDetailSelectors.canPauseActiveTask(state)).toBe(false);
    });

    it('should return false for scheduled task', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status: 'scheduled' } },
      });
      expect(taskDetailSelectors.canPauseActiveTask(state)).toBe(false);
    });
  });

  describe('canCancelActiveTask', () => {
    it.each(['running', 'paused', 'backlog', 'scheduled'] as const)(
      'should return true for %s task',
      (status) => {
        const state = createState({
          activeTaskId: 'T-1',
          taskDetailMap: { 'T-1': { ...mockDetail, status } },
        });
        expect(taskDetailSelectors.canCancelActiveTask(state)).toBe(true);
      },
    );

    it.each(['completed', 'canceled'] as const)('should return false for %s task', (status) => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': { ...mockDetail, status } },
      });
      expect(taskDetailSelectors.canCancelActiveTask(state)).toBe(false);
    });
  });

  describe('isTaskDetailLoading', () => {
    it('should return true when no activeTaskId', () => {
      expect(taskDetailSelectors.isTaskDetailLoading(createState())).toBe(true);
    });

    it('should return true when detail not in map', () => {
      const state = createState({ activeTaskId: 'T-1', taskDetailMap: {} });
      expect(taskDetailSelectors.isTaskDetailLoading(state)).toBe(true);
    });

    it('should return false when detail exists', () => {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: { 'T-1': mockDetail },
      });
      expect(taskDetailSelectors.isTaskDetailLoading(state)).toBe(false);
    });
  });

  describe('taskDetailById', () => {
    it('should return detail for given id', () => {
      const state = createState({ taskDetailMap: { 'T-1': mockDetail } });
      expect(taskDetailSelectors.taskDetailById('T-1')(state)).toEqual(mockDetail);
    });

    it('should return undefined for missing id', () => {
      const state = createState({ taskDetailMap: {} });
      expect(taskDetailSelectors.taskDetailById('T-999')(state)).toBeUndefined();
    });
  });
});

describe('activeTaskRuntimeConfig', () => {
  it('exposes values and sources without depending on task lifecycle status', () => {
    for (const status of ['backlog', 'running', 'paused'] as const) {
      const state = createState({
        activeTaskId: 'T-1',
        taskDetailMap: {
          'T-1': { ...mockDetail, config: { model: 'gpt-5.4' }, status },
        },
      });
      expect(
        taskDetailSelectors.activeTaskRuntimeConfig({
          type: 'codex',
          model: 'gpt-5.5',
          effort: 'high',
          speed: 'fast',
        })(state),
      ).toEqual([
        { key: 'runtime', source: 'agent', value: 'codex' },
        { key: 'model', source: 'task', value: 'gpt-5.4' },
        { key: 'effort', source: 'agent', value: 'high' },
        { key: 'speed', source: 'agent', value: 'fast' },
      ]);
    }
  });

  /** @example Runtime snapshots do not replace a user-provider API binding in Task previews. */
  it('keeps runtime identity snapshots out of API-auth Task model overrides', () => {
    // ROOT CAUSE:
    //
    // API pins accept provider IDs, so codex/openai from a Task snapshot previously
    // became a native model in the inspector while server dispatch ignored it.
    // Filter routing identities when converting Task config into a runtime pin.
    const state = createState({
      activeTaskId: 'T-1',
      taskDetailMap: {
        'T-1': { ...mockDetail, config: { model: 'codex', provider: 'openai' } },
      },
    });
    const provider = {
      apiConfig: { model: 'deepseek-v4-pro', providerId: 'deepseek' },
      authMode: 'api' as const,
      type: 'codex' as const,
    };
    /** @example codex/openai is a routing identity; the native API model stays inherited. */
    expect(taskDetailSelectors.activeTaskRuntimeConfig(provider)(state)?.[1]).toEqual({
      key: 'model',
      source: 'agent',
      value: 'deepseek-v4-pro',
    });
    state.taskDetailMap['T-1'].config = { model: 'deepseek-v4-flash', provider: 'deepseek' };
    /** @example Explicit native Task models continue to override the Agent's API model. */
    expect(taskDetailSelectors.activeTaskRuntimeConfig(provider)(state)?.[1]).toEqual({
      key: 'model',
      source: 'task',
      value: 'deepseek-v4-flash',
    });
  });

  it('restores Agent values when the Task pin is cleared', () => {
    const state = createState({
      activeTaskId: 'T-1',
      taskDetailMap: { 'T-1': { ...mockDetail, config: {} } },
    });
    expect(
      taskDetailSelectors.activeTaskRuntimeConfig({ type: 'codex', model: 'gpt-5.5' })(state)?.[1],
    ).toEqual({ key: 'model', source: 'agent', value: 'gpt-5.5' });
    expect(taskDetailSelectors.activeTaskRuntimeConfig(undefined)(state)).toBeUndefined();
  });
});

describe('activeTaskScheduleNotifyOnSuccess', () => {
  it('defaults to on without a Channel delivery and off with one, unless the task set it', () => {
    const stateOf = (detail: TaskDetailData) =>
      createState({ activeTaskId: 'T-1', taskDetailMap: { 'T-1': detail } });

    expect(taskDetailSelectors.activeTaskScheduleNotifyOnSuccess(stateOf({ ...mockDetail }))).toBe(
      true,
    );
    expect(
      taskDetailSelectors.activeTaskScheduleNotifyOnSuccess(
        stateOf({ ...mockDetail, schedule: { notifyOnSuccess: false } }),
      ),
    ).toBe(false);
    expect(
      taskDetailSelectors.activeTaskScheduleNotifyOnSuccess(
        stateOf({ ...mockDetail, channelDelivery: { channelId: 'chn_1', threadId: null } }),
      ),
    ).toBe(false);
    expect(
      taskDetailSelectors.activeTaskScheduleNotifyOnSuccess(
        stateOf({
          ...mockDetail,
          channelDelivery: { channelId: 'chn_1', threadId: null },
          schedule: { notifyOnSuccess: true },
        }),
      ),
    ).toBe(true);
  });
});
