import { describe, expect, it } from 'vitest';

import { agentIdentityLines } from './agentIdentityLines';

describe('agentIdentityLines', () => {
  it.each([
    [
      'the name, then the role',
      { name: '阿灿 Alien', title: '运营增长分析' },
      ['**阿灿 Alien**', 'Title (role): 运营增长分析'],
    ],
    ['the title of an agent without a name', { name: ' ', title: 'Helper' }, ['**Helper**']],
    ['only the name when there is no role', { name: 'Alice', title: null }, ['**Alice**']],
    ['nothing for an agent with neither', {}, []],
  ])('shows %s', (_case, agent, lines) => {
    expect(agentIdentityLines(agent)).toEqual(lines);
  });
});
