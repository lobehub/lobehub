import { describe, expect, it } from 'vitest';

import { getSystemPromptForShareVisitor, systemPrompt } from './systemRole';

describe('builtin-tool-activator systemRole', () => {
  it('includes upfront batch activation, skill activation, and skill store discovery in default prompt', () => {
    expect(systemPrompt).toContain('activateTools');
    expect(systemPrompt).toContain('<available_tools>');
    expect(systemPrompt).toContain('reason');
    expect(systemPrompt).toContain('activateSkill');
    expect(systemPrompt).toContain('<selected_skill_context>');
    expect(systemPrompt).toContain('<skill_store_discovery>');
    expect(systemPrompt).toContain('builtin-skill-store');
  });

  it('gates Skill Store activation on availability and directs active stores to their API', () => {
    expect(systemPrompt).toContain('If builtin-skill-store is in <available_tools>, activate it');
    expect(systemPrompt).toContain('If already active, call it directly.');
  });

  it('omits skill store discovery for share visitors and gates activateSkill on withSkills', () => {
    const withoutSkills = getSystemPromptForShareVisitor({ withSkills: false });
    expect(withoutSkills).toContain('activateTools');
    expect(withoutSkills).not.toContain('builtin-skill-store');
    expect(withoutSkills).not.toContain('<skill_store_discovery>');
    expect(withoutSkills).not.toContain('activateSkill');

    const withSkills = getSystemPromptForShareVisitor({ withSkills: true });
    expect(withSkills).toContain('activateTools');
    expect(withSkills).toContain('activateSkill');
    expect(withSkills).toContain('<selected_skill_context>');
    expect(withSkills).not.toContain('builtin-skill-store');
    expect(withSkills).not.toContain('<skill_store_discovery>');
  });

  it('sends every visual and card inline when inline visuals are present', () => {
    expect(systemPrompt).toContain('<visual_answers>');
    expect(systemPrompt).toContain('```a2ui');
    expect(systemPrompt).toContain('do not activate lobe-a2ui to draw them');
  });

  it('falls back to lobe-a2ui cards for scannable answers when inline visuals are absent', () => {
    expect(systemPrompt).toContain('Without <inline_visuals>');
    expect(systemPrompt).toContain('answer with a card');
  });

  it('sends rendered work to the artboard even when inline visuals are present', () => {
    expect(systemPrompt).toContain('when builtin-artboard is in <available_tools>');
    expect(systemPrompt).toContain(
      'activate builtin-artboard and lay it out there, with or without <inline_visuals>',
    );
  });
});
