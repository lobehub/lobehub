import { describe, expect, it } from 'vitest';

import { getTaskStatusMeta, isScheduledTask, STATUS_META } from './taskStatusMeta';

describe('getTaskStatusMeta', () => {
  it('reads a one-off paused task as pending review', () => {
    expect(getTaskStatusMeta('paused')).toBe(STATUS_META.paused);
    expect(getTaskStatusMeta('paused', false).labelKey).toBe('status.paused');
  });

  it('reads a scheduled paused task as paused, keeping its glyph', () => {
    const meta = getTaskStatusMeta('paused', true);

    expect(meta.label).toBe('Paused');
    expect(meta.labelKey).toBe('status.pausedScheduled');
    expect(meta.icon).toBe(STATUS_META.paused.icon);
    expect(meta.color).toBe(STATUS_META.paused.color);
  });

  it('leaves every other status of a scheduled task unchanged', () => {
    expect(getTaskStatusMeta('scheduled', true)).toBe(STATUS_META.scheduled);
    expect(getTaskStatusMeta('running', true)).toBe(STATUS_META.running);
    expect(getTaskStatusMeta('backlog', true)).toBe(STATUS_META.backlog);
  });
});

describe('isScheduledTask', () => {
  it('treats schedule and heartbeat automation as scheduled', () => {
    expect(isScheduledTask({ automationMode: 'schedule' })).toBe(true);
    expect(isScheduledTask({ automationMode: 'heartbeat' })).toBe(true);
  });

  it('treats a task without automation as one-off', () => {
    expect(isScheduledTask({ automationMode: null })).toBe(false);
    expect(isScheduledTask({})).toBe(false);
  });
});
