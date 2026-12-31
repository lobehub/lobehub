// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import type { AgentModel as AgentModelType } from '../agent';

const { onAgentRenamed } = vi.hoisted(() => ({ onAgentRenamed: vi.fn() }));
vi.mock('@/business/server/channel/onAgentRenamed', () => ({ onAgentRenamed }));

const serverDB: LobeChatDatabase = await getTestDB();

let AgentModel: typeof AgentModelType;

// The server-db suite runs with `isolate: false`, so a file that loaded `../agent` earlier leaves
// it bound to the real hook. Load a fresh copy bound to this file's mock, and drop it afterwards.
beforeAll(async () => {
  vi.resetModules();
  ({ AgentModel } = await import('../agent'));
});

afterAll(() => {
  vi.doUnmock('@/business/server/channel/onAgentRenamed');
  vi.resetModules();
});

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

  it('reports a new gender on the character card, and nothing else about the card', async () => {
    const model = new AgentModel(serverDB, userId);
    await model.update(agentId, { profile: { gender: 'male' } });

    expect(onAgentRenamed).toHaveBeenCalledTimes(1);
    expect(onAgentRenamed.mock.calls[0][0].previous.gender).toBeNull();

    await model.update(agentId, { profile: { gender: 'male', mbti: 'INTJ' } });
    expect(onAgentRenamed).toHaveBeenCalledTimes(1);
  });

  it('reports a new call voice, and stays quiet when it is saved unchanged', async () => {
    const model = new AgentModel(serverDB, userId);
    await model.updateConfig(agentId, { tts: { voice: { live: 'xuesong' } } });
    await model.updateConfig(agentId, { tts: { voice: { live: 'xuesong' } } });

    expect(onAgentRenamed).toHaveBeenCalledTimes(1);

    await model.updateConfig(agentId, { tts: { voice: { live: 'maiya' } } });
    expect(onAgentRenamed).toHaveBeenLastCalledWith(
      expect.objectContaining({ previous: expect.objectContaining({ voice: 'xuesong' }) }),
    );
  });

  it('reports a call voice written through update', async () => {
    await new AgentModel(serverDB, userId).update(agentId, {
      tts: { ttsService: 'openai', voice: { live: 'xuesong', openai: 'alloy' } },
    });

    expect(onAgentRenamed).toHaveBeenCalledTimes(1);
    expect(onAgentRenamed.mock.calls[0][0].previous.voice).toBeNull();
  });

  it('stays quiet when a tts write leaves the call voice unset', async () => {
    await new AgentModel(serverDB, userId).update(agentId, {
      tts: { showAllLocaleVoice: true, ttsService: 'openai', voice: { openai: 'alloy' } },
    });

    expect(onAgentRenamed).not.toHaveBeenCalled();
  });
});
