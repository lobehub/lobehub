import { describe, expect, it } from 'vitest';

import { mergeParts, partLabelKey } from './contextParts';

const part = (id: string, tokens: number) => ({ estimated: true, id, label: id, tokens });

describe('partLabelKey', () => {
  it('never shows the name of a provider in the code', () => {
    expect(partLabelKey('ToolSystemRoleProvider')).toBe('turn.context.part.tools');
    expect(partLabelKey('runtime_configuration')).toBe('turn.context.part.runtime');
    expect(partLabelKey('constructor')).toBe('turn.context.part.runtime');
  });
});

describe('mergeParts', () => {
  it('shows one row for each name, largest first', () => {
    const merged = mergeParts([
      part('conversation', 10),
      part('runtime_configuration', 4),
      part('SandboxChangesInjector', 8),
      part('PlanInjector', 0),
    ]);
    expect(merged.map(({ id, tokens }) => [id, tokens])).toEqual([
      ['runtime_configuration', 12],
      ['conversation', 10],
    ]);
  });

  it('keeps the items of merged parts adding up', () => {
    const [skills] = mergeParts([
      { ...part('SkillContextProvider', 6), children: [part('pdf', 4), part('other', 2)] },
      part('SkillChangesInjector', 3),
    ]);
    expect(skills.tokens).toBe(9);
    expect(skills.children?.map(({ id, tokens }) => [id, tokens])).toEqual([
      ['other', 5],
      ['pdf', 4],
    ]);
  });
});
