import { describe, expect, it } from 'vitest';

import {
  getResultGroupOrder,
  RESULT_GROUP_ORDER_AGENT_SCOPED,
  RESULT_GROUP_ORDER_GLOBAL,
} from './resultGroupOrder';

describe('getResultGroupOrder', () => {
  it('prioritizes topics and messages ahead of tasks and goals when agent-scoped', () => {
    const order = getResultGroupOrder(true);

    expect(order).toBe(RESULT_GROUP_ORDER_AGENT_SCOPED);
    expect(order.slice(0, 4)).toEqual(['topic', 'message', 'task', 'goal']);
    expect(new Set(order)).toEqual(new Set(RESULT_GROUP_ORDER_GLOBAL));
  });

  it('preserves global ordering when no agent scope is active', () => {
    const order = getResultGroupOrder(false);

    expect(order).toBe(RESULT_GROUP_ORDER_GLOBAL);
    expect(order.slice(0, 6)).toEqual(['task', 'goal', 'message', 'agent', 'chatGroup', 'topic']);
  });
});
