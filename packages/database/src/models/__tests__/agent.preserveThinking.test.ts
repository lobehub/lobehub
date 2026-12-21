// @vitest-environment node
import { AgentChatConfigSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'preserve-thinking-test-user-id';
const agentModel = new AgentModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel.updateConfig preserveThinking', () => {
  it('hands the choice back to the model when cleared with null', async () => {
    const [agent] = await serverDB
      .insert(agents)
      .values({ chatConfig: { historyCount: 5, preserveThinking: true }, userId })
      .returning();
    const patch = AgentChatConfigSchema.partial().parse({ preserveThinking: null });

    await agentModel.updateConfig(agent.id, {
      chatConfig: { preserveThinking: patch.preserveThinking },
    });

    const row = await serverDB.query.agents.findFirst({ where: eq(agents.id, agent.id) });
    expect(row?.chatConfig).toMatchObject({ historyCount: 5, preserveThinking: null });
  });
});
