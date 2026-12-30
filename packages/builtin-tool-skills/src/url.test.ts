import { describe, expect, it } from 'vitest';

import { buildSkillUrl } from './url';

describe('buildSkillUrl', () => {
  it('builds the skill page address', () => {
    expect(buildSkillUrl('https://app.lobehub.com/', 'skl_1')).toBe(
      'https://app.lobehub.com/skills/skl_1',
    );
  });

  it('keeps the workspace prefix', () => {
    expect(buildSkillUrl('https://app.lobehub.com', 'skl_1', { workspaceSlug: 'team' })).toBe(
      'https://app.lobehub.com/team/skills/skl_1',
    );
  });

  it('needs an origin', () => {
    expect(buildSkillUrl(undefined, 'skl_1')).toBeUndefined();
    expect(buildSkillUrl('', 'skl_1')).toBeUndefined();
  });
});
