import { describe, expect, it } from 'vitest';

import { skillLocationPath } from './paths';

describe('skillLocationPath', () => {
  it('opens an agent’s own skill beside the other skills of that agent', () => {
    expect(skillLocationPath({ agentId: 'agt_1', id: 'skl_1' })).toBe(
      '/skills/agent/agt_1?skill=skl_1',
    );
  });

  it('opens a skill no agent owns in the library', () => {
    expect(skillLocationPath({ id: 'skl_1' })).toBe('/skills?skill=skl_1');
  });
});
