import { describe, expect, it } from 'vitest';

import { groupSkillsByAgent } from './groupByAgent';

const row = (
  agentId: string,
  names: { name?: string | null; title?: string | null },
  id: string,
) => ({
  agentAvatar: null,
  agentBackgroundColor: null,
  agentId,
  agentName: names.name ?? null,
  agentTitle: names.title ?? null,
  description: '',
  id,
  name: id,
  updatedAt: new Date(),
});

describe('groupSkillsByAgent', () => {
  it('keeps the server order and labels each agent by name, then title, then the fallback', () => {
    const groups = groupSkillsByAgent(
      [
        row('a', { name: 'Ada', title: 'Writer' }, 's1'),
        row('a', { name: 'Ada', title: 'Writer' }, 's2'),
        row('b', { title: 'Reviewer' }, 's3'),
        row('c', {}, 's4'),
      ],
      'Untitled',
    );

    expect(groups.map((g) => [g.agentName, g.skills.map((s) => s.id)])).toEqual([
      ['Ada', ['s1', 's2']],
      ['Reviewer', ['s3']],
      ['Untitled', ['s4']],
    ]);
  });
});
