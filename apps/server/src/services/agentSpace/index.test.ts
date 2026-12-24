// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { migrateAgentSpace } from './index';

const { migrateBatch } = vi.hoisted(() => ({
  migrateBatch: vi.fn(),
}));

vi.mock('@/database/repositories/agentSpace', () => ({
  AgentSpaceRepository: class {
    migrateBatch = migrateBatch;
  },
}));

const params = { agentId: 'agt_1', db: {} as LobeChatDatabase, userId: 'user-1' };

const batch = (result: {
  done: boolean;
  ejected?: number;
  migrated?: number;
  skipped?: boolean;
}) => ({
  adopted: 0,
  ejected: 0,
  migrated: 0,
  skipped: false,
  ...result,
});

describe('migrateAgentSpace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs without consulting the agent_knowledge_space flag', async () => {
    migrateBatch.mockResolvedValueOnce(batch({ done: true, migrated: 4 }));

    await expect(migrateAgentSpace(params)).resolves.toEqual({
      adopted: 0,
      ejected: 0,
      migrated: 4,
    });
    expect(migrateBatch).toHaveBeenCalledWith('agt_1');
  });

  it('stops as soon as the agent is done, adding up both directions', async () => {
    migrateBatch
      .mockResolvedValueOnce(batch({ done: false, ejected: 2, migrated: 200 }))
      .mockResolvedValueOnce(batch({ done: true, migrated: 3 }));

    await expect(migrateAgentSpace(params)).resolves.toEqual({
      adopted: 0,
      ejected: 2,
      migrated: 203,
    });
    expect(migrateBatch).toHaveBeenCalledTimes(2);
  });

  it('stops when another batch holds the agent', async () => {
    migrateBatch.mockResolvedValue(batch({ done: false, skipped: true }));

    await expect(migrateAgentSpace(params)).resolves.toEqual({
      adopted: 0,
      ejected: 0,
      migrated: 0,
    });
    expect(migrateBatch).toHaveBeenCalledTimes(1);
  });

  it('bounds the work of one access', async () => {
    migrateBatch.mockResolvedValue(batch({ done: false, migrated: 200 }));

    await expect(migrateAgentSpace(params)).resolves.toEqual({
      adopted: 0,
      ejected: 0,
      migrated: 1000,
    });
    expect(migrateBatch).toHaveBeenCalledTimes(5);
  });
});
