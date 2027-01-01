// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { announceAgentWrites } from './announceAgentWrites';

const emitChange = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/realtime/emitChange', () => ({ emitChange }));

const db = {} as never;

describe('announceAgentWrites', () => {
  const runtime = () => ({
    read: vi.fn(async () => ({ content: 'agent', success: true })),
    update: vi.fn(async (ok: boolean) => ({ content: ok ? 'done' : 'refused', success: ok })),
  });

  it('announces a listed write that succeeded, to the workspace it belongs to', async () => {
    emitChange.mockClear();
    const wrapped = announceAgentWrites(runtime(), ['update'], {
      db,
      userId: 'u1',
      workspaceId: 'ws1',
    });

    await expect(wrapped.update(true)).resolves.toMatchObject({ content: 'done' });
    expect(emitChange).toHaveBeenCalledWith('agents', { db, userIds: ['u1'], workspaceId: 'ws1' });
  });

  it('stays silent for a failed write and for an api that only reads', async () => {
    emitChange.mockClear();
    const wrapped = announceAgentWrites(runtime(), ['update'], { db, userId: 'u1' });

    await wrapped.update(false);
    await wrapped.read();
    expect(emitChange).not.toHaveBeenCalled();
  });
});
