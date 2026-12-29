import { describe, expect, it } from 'vitest';

import {
  goalsAndTasksTabPath,
  goalsAndTasksTabs,
  resolveGoalsAndTasksTabAction,
} from './AgentGoalsAndTasksTabs';

describe('goalsAndTasksTabs', () => {
  it('leaves scheduled tasks to their own sidebar entry on an agent', () => {
    expect(goalsAndTasksTabs({ agentId: 'agt_1' })).toEqual(['tasks', 'goals']);
  });

  it('keeps the scheduled tab on the global pages', () => {
    expect(goalsAndTasksTabs()).toEqual(['tasks', 'goals', 'scheduled']);
    expect(goalsAndTasksTabs({ showMine: true })).toEqual(['mine', 'tasks', 'goals', 'scheduled']);
  });
});

describe('goalsAndTasksTabPath', () => {
  it('addresses scheduled tasks as a collection of the tasks route', () => {
    expect(goalsAndTasksTabPath('tasks')).toBe('/tasks');
    expect(goalsAndTasksTabPath('scheduled')).toBe('/tasks?collection=scheduled');
    expect(goalsAndTasksTabPath('goals')).toBe('/goals');
  });

  it('addresses the full list by param where My tasks owns the bare URL', () => {
    expect(goalsAndTasksTabPath('mine', undefined, { showMine: true })).toBe('/tasks');
    expect(goalsAndTasksTabPath('tasks', undefined, { showMine: true })).toBe(
      '/tasks?collection=all',
    );
  });

  it('scopes every tab to the agent', () => {
    expect(goalsAndTasksTabPath('tasks', 'agt_1')).toBe('/agent/agt_1/tasks');
    expect(goalsAndTasksTabPath('scheduled', 'agt_1')).toBe(
      '/agent/agt_1/tasks?collection=scheduled',
    );
    expect(goalsAndTasksTabPath('goals', 'agt_1')).toBe('/agent/agt_1/goals');
  });

  it('scopes every tab to the project', () => {
    expect(goalsAndTasksTabPath('tasks', undefined, { projectId: 'prj_1' })).toBe(
      '/project/prj_1/tasks',
    );
    expect(goalsAndTasksTabPath('scheduled', undefined, { projectId: 'prj_1' })).toBe(
      '/project/prj_1/tasks?collection=scheduled',
    );
    expect(goalsAndTasksTabPath('goals', undefined, { projectId: 'prj_1' })).toBe(
      '/project/prj_1/goals',
    );
  });
});

describe('resolveGoalsAndTasksTabAction', () => {
  it('opens scheduled tasks by navigation from the goals page', () => {
    expect(resolveGoalsAndTasksTabAction('scheduled', { agentId: 'agt_1' })).toEqual({
      path: '/agent/agt_1/tasks?collection=scheduled',
      type: 'navigate',
    });
    expect(resolveGoalsAndTasksTabAction('tasks')).toEqual({ path: '/tasks', type: 'navigate' });
  });

  it('switches task collections in place on the tasks page', () => {
    const options = { agentId: 'agt_1', switchesCollectionInPlace: true };

    expect(resolveGoalsAndTasksTabAction('scheduled', options)).toEqual({
      collection: 'scheduled',
      type: 'collection',
    });
    expect(resolveGoalsAndTasksTabAction('tasks', options)).toEqual({
      collection: 'tasks',
      type: 'collection',
    });
  });

  it("leaves a project's tasks page for the project's goals", () => {
    expect(
      resolveGoalsAndTasksTabAction('goals', {
        projectId: 'prj_1',
        switchesCollectionInPlace: true,
      }),
    ).toEqual({ path: '/project/prj_1/goals', type: 'navigate' });
  });

  it('still leaves the tasks page for goals', () => {
    expect(
      resolveGoalsAndTasksTabAction('goals', { agentId: 'agt_1', switchesCollectionInPlace: true }),
    ).toEqual({ path: '/agent/agt_1/goals', type: 'navigate' });
  });
});
