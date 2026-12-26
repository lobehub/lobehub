import { describe, expect, it } from 'vitest';

import { taskResultStatusKey } from './taskResults';

describe('taskResultStatusKey', () => {
  it('reads a one-off paused task as pending review', () => {
    expect(taskResultStatusKey({ automationMode: null, status: 'paused' })).toBe(
      'taskDetail.status.paused',
    );
  });

  it('reads a scheduled paused task as paused', () => {
    expect(taskResultStatusKey({ automationMode: 'schedule', status: 'paused' })).toBe(
      'taskDetail.status.pausedScheduled',
    );
    expect(taskResultStatusKey({ automationMode: 'heartbeat', status: 'paused' })).toBe(
      'taskDetail.status.pausedScheduled',
    );
  });

  it('keeps other statuses of a scheduled task', () => {
    expect(taskResultStatusKey({ automationMode: 'schedule', status: 'running' })).toBe(
      'taskDetail.status.running',
    );
  });

  it('keeps the raw key for an unknown status', () => {
    expect(taskResultStatusKey({ automationMode: 'schedule', status: 'archived' })).toBe(
      'taskDetail.status.archived',
    );
    expect(taskResultStatusKey({ status: 'constructor' })).toBe('taskDetail.status.constructor');
  });
});
