import { beforeEach, describe, expect, it, vi } from 'vitest';

import { taskDetailLoader } from './taskDetailLoader';

const preHydrateTaskDetail = vi.fn(async () => {});
const activeWorkspace = vi.hoisted(() => ({ slug: null as string | null }));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  getActiveWorkspaceSlug: () => activeWorkspace.slug,
}));

vi.mock('@/store/task', () => ({
  getTaskStoreState: () => ({ preHydrateTaskDetail }),
}));

beforeEach(() => {
  preHydrateTaskDetail.mockClear();
  activeWorkspace.slug = null;
});

describe('taskDetailLoader', () => {
  it('seeds the persisted detail of the task the URL opens', async () => {
    await expect(taskDetailLoader({ params: { taskId: 'T-12' } })).resolves.toBeNull();

    expect(preHydrateTaskDetail).toHaveBeenCalledWith('T-12');
  });

  it('seeds inside the active workspace', async () => {
    activeWorkspace.slug = 'acme';

    await taskDetailLoader({ params: { taskId: 'T-12', workspaceSlug: 'acme' } });

    expect(preHydrateTaskDetail).toHaveBeenCalledWith('T-12');
  });

  it('reads nothing while the URL enters another workspace', async () => {
    activeWorkspace.slug = 'acme';

    await taskDetailLoader({ params: { taskId: 'T-12', workspaceSlug: 'other' } });
    await taskDetailLoader({ params: { taskId: 'T-12' } });

    expect(preHydrateTaskDetail).not.toHaveBeenCalled();
  });

  it('reads nothing without a task reference', async () => {
    await taskDetailLoader({ params: {} });

    expect(preHydrateTaskDetail).not.toHaveBeenCalled();
  });

  it('never holds the route on a stalled storage read', async () => {
    vi.useFakeTimers();
    preHydrateTaskDetail.mockImplementationOnce(() => new Promise<void>(() => {}));

    const pending = taskDetailLoader({ params: { taskId: 'T-12' } });
    await vi.advanceTimersByTimeAsync(100);

    await expect(pending).resolves.toBeNull();
    vi.useRealTimers();
  });
});
