// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const { onAgentRenamed } = vi.hoisted(() => ({ onAgentRenamed: vi.fn() }));
vi.mock('@/business/server/channel/onAgentRenamed', () => ({ onAgentRenamed }));

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-profile-hook-user';
const agentId = 'agent-profile-hook';

beforeEach(async () => {
  onAgentRenamed.mockReset();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB
    .insert(agents)
    .values({ avatar: '🤖', id: agentId, slug: agentId, title: 'Writer', userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel profile change hook', () => {
  it('reports an avatar change written through update', async () => {
    await new AgentModel(serverDB, userId).update(agentId, { avatar: '🦊' });

    expect(onAgentRenamed).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId,
        previous: expect.objectContaining({ avatar: '🤖', title: 'Writer' }),
      }),
    );
  });

  it('reports an avatar change written through updateConfig', async () => {
    await new AgentModel(serverDB, userId).updateConfig(agentId, { avatar: '🦊' });

    expect(onAgentRenamed).toHaveBeenCalledTimes(1);
    expect(onAgentRenamed.mock.calls[0][0].previous.avatar).toBe('🤖');
  });

  it('stays quiet when the avatar is written unchanged', async () => {
    await new AgentModel(serverDB, userId).update(agentId, { avatar: '🤖' });

    expect(onAgentRenamed).not.toHaveBeenCalled();
  });
});
