import { describe, expect, it } from 'vitest';

import { SCHEDULED_TASK_VIEW_MODES } from './AgentTasksPage';
import { ALL_TASK_VIEW_MODES, resolveOfferedViewMode } from './TasksGroupConfig';

describe('resolveOfferedViewMode', () => {
  it('keeps a mode the collection offers', () => {
    expect(resolveOfferedViewMode('kanban', ALL_TASK_VIEW_MODES)).toBe('kanban');
    expect(resolveOfferedViewMode('calendar', SCHEDULED_TASK_VIEW_MODES)).toBe('calendar');
  });

  it('offers the calendar only on the scheduled tab', () => {
    // Ordinary tasks have no time to place, so the list / board tabs never show one.
    expect(resolveOfferedViewMode('calendar', ALL_TASK_VIEW_MODES)).toBe('list');
    expect(resolveOfferedViewMode('kanban', SCHEDULED_TASK_VIEW_MODES)).toBe('list');
  });
});
