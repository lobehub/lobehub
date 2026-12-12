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

const userId = 'agent-rename-notify-user';
const agentId = 'agent-rename-notify-agent';

const agentModel = () => new AgentModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({
    id: agentId,
    title: 'Stable title',
    userId,
  });
  onAgentRenamed.mockReset();
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel rename notification', () => {
  it('stays quiet when the write keeps name and title unchanged', async () => {
    await agentModel().update(agentId, { title: 'Stable title' });

    expect(onAgentRenamed).not.toHaveBeenCalled();
  });

  it('reports a committed rename once', async () => {
    await agentModel().update(agentId, { title: 'Renamed title' });

    expect(onAgentRenamed).toHaveBeenCalledTimes(1);
    expect(onAgentRenamed).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId,
        previous: expect.objectContaining({ title: 'Stable title' }),
      }),
    );
  });

  it('keeps the write committed when the observer throws', async () => {
    const error = new Error('channel unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    onAgentRenamed.mockRejectedValueOnce(error);

    await expect(
      agentModel().update(agentId, { title: 'Renamed despite failure' }),
    ).resolves.toBeDefined();

    expect(consoleError).toHaveBeenCalledWith('[AgentModel] onAgentRenamed failed:', error);
    consoleError.mockRestore();

    const [row] = await serverDB.select().from(agents);
    expect(row.title).toBe('Renamed despite failure');
  });
});
