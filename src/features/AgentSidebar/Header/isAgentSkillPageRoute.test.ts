import { describe, expect, it } from 'vitest';

import { isAgentSkillPageRoute } from './isAgentSkillPageRoute';

describe('isAgentSkillPageRoute', () => {
  it('matches a skill page with or without a workspace slug', () => {
    expect(isAgentSkillPageRoute('/agent/agt_1/skills/skl_1')).toBe(true);
    expect(isAgentSkillPageRoute('/lobehub/agent/agt_1/skills/skl_1')).toBe(true);
    expect(isAgentSkillPageRoute('/_dangerous_local_dev_proxy/agent/agt_1/skills/skl_1')).toBe(
      true,
    );
  });

  it('leaves the profile Skills tab and other pages out', () => {
    expect(isAgentSkillPageRoute('/agent/agt_1/skills')).toBe(false);
    expect(isAgentSkillPageRoute('/skills/skl_1')).toBe(false);
    expect(isAgentSkillPageRoute('/agent/agt_1/docs/docs_1')).toBe(false);
  });
});
