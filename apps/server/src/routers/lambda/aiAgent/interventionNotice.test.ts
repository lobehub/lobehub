import { beforeEach, describe, expect, it, vi } from 'vitest';

import { emitChange } from '@/server/services/realtime';

import { announceInterventionResolved } from './interventionNotice';

vi.mock('@/server/services/realtime', () => ({ emitChange: vi.fn() }));

describe('announceInterventionResolved', () => {
  beforeEach(() => vi.clearAllMocks());

  it("notifies the workspace's members for a workspace conversation", () => {
    const serverDB = {} as never;
    announceInterventionResolved({ serverDB, userId: 'user_1', workspaceId: 'ws_1' });
    expect(emitChange).toHaveBeenCalledWith('interventions', {
      db: serverDB,
      userIds: ['user_1'],
      workspaceId: 'ws_1',
    });
  });

  it("notifies only the user's own devices outside a workspace", () => {
    announceInterventionResolved({ serverDB: {} as never, userId: 'user_1', workspaceId: null });
    expect(emitChange).toHaveBeenCalledWith('interventions', { userIds: ['user_1'] });
  });
});
