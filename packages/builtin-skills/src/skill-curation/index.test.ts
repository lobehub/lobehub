import { describe, expect, it } from 'vitest';

import { agentScopedBuiltinSkills, getAgentScopedBuiltinSkills } from '../agentScoped';
import { builtinSkills } from '../index';
import { builtinSkillManifests } from '../manifests';
import { SkillCurationIdentifier } from './manifest';

/**
 * `skill-curation` belongs to the Skill Curator alone: it must stay out of every public list
 * (catalogs, pickers, share grants are built from them) and resolve only for that agent.
 */
describe('skill-curation scope', () => {
  it('is not a public builtin skill', () => {
    expect(builtinSkills.map((skill) => skill.identifier)).not.toContain(SkillCurationIdentifier);
    expect(builtinSkillManifests.map((skill) => skill.identifier)).not.toContain(
      SkillCurationIdentifier,
    );
  });

  it('resolves only for the skill-curator agent', () => {
    expect(getAgentScopedBuiltinSkills('skill-curator').map((skill) => skill.identifier)).toEqual([
      SkillCurationIdentifier,
    ]);
    expect(getAgentScopedBuiltinSkills('skill-management')).toEqual([]);
    expect(getAgentScopedBuiltinSkills('inbox')).toEqual([]);
    expect(getAgentScopedBuiltinSkills(undefined)).toEqual([]);
  });

  it('teaches reading the sources with lh topic view', () => {
    const [skill] = agentScopedBuiltinSkills['skill-curator'];
    expect(skill.content).toContain('lh topic view');
  });

  /** The registry rejects a new skill without this section, so leaving it out costs a failed write. */
  it('asks for the Self-update section a create is rejected without', () => {
    const [skill] = agentScopedBuiltinSkills['skill-curator'];
    expect(skill.content).toMatch(/^## Self-update$/m);
  });
});
