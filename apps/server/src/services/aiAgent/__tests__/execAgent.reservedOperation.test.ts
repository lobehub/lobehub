// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { users } from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { AiAgentService } from '../index';

const db = await getTestDB();
const userId = 'user_reserved_operation';

describe('AiAgentService.execAgent with a reserved operation', () => {
  beforeEach(async () => {
    await db.delete(users);
    await db.insert(users).values({ id: userId });
  });

  it('refuses a reservation that does not match before it resolves the agent', async () => {
    await expect(
      new AiAgentService(db, userId).execAgent({
        agentId: 'agt_missing',
        prompt: 'Hello',
        reservedOperationId: 'op_missing',
      }),
    ).rejects.toThrow('The reserved operation does not match this execution');
  });
});
