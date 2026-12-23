import { describe, expect, it } from 'vitest';

import { builtinSkills } from '../index';
import { builtinSkillManifests } from '../manifests';
import { VentGuideIdentifier, VentGuideSkill } from './index';

describe('vent guidance skill', () => {
  it('is loadable by runs but never shown as a user-selectable skill', () => {
    expect(builtinSkills.map((skill) => skill.identifier)).toContain(VentGuideIdentifier);
    expect(builtinSkillManifests.map((skill) => skill.identifier)).not.toContain(
      VentGuideIdentifier,
    );
  });

  it('covers the conditions that must not be vented', () => {
    for (const text of [
      'DEVICE_OFFLINE',
      'Read-only file system',
      'not_onboarded',
      'cloud computer',
    ]) {
      expect(VentGuideSkill.content).toContain(text);
    }
  });
});
