// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'hetero-env-test-user-id';
const agentModel = new AgentModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel.updateConfig CLI environment variables', () => {
  const updateEnv = async (env: Record<string, string | undefined>) => {
    const [agent] = await serverDB
      .insert(agents)
      .values({
        agencyConfig: {
          heterogeneousProvider: { env: { API_KEY: 'sk', FLAG: '1' }, type: 'claude-code' },
        },
        userId,
      })
      .returning();
    await agentModel.updateConfig(agent.id, { agencyConfig: { heterogeneousProvider: { env } } });
    const row = await serverDB.query.agents.findFirst({
      where: (table, { eq }) => eq(table.id, agent.id),
    });
    return row?.agencyConfig?.heterogeneousProvider?.env;
  };

  it('removes a variable the patch sets to undefined', async () => {
    // Regression: the deep merge kept the old value, so a deleted secret came back.
    expect(await updateEnv({ API_KEY: undefined })).toStrictEqual({ FLAG: '1' });
  });

  it('keeps the variables the patch does not name', async () => {
    expect(await updateEnv({ OTHER: '2' })).toStrictEqual({ API_KEY: 'sk', FLAG: '1', OTHER: '2' });
  });
});
