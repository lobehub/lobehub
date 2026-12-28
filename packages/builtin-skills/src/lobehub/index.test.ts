import { describe, expect, it } from 'vitest';

import { LobeHubSkill } from './index';

const referencedPaths = (text: string) =>
  [...new Set(text.match(/references\/[\w/-]+/g) ?? [])].map((path) => path.replace(/\/$/, ''));

describe('LobeHubSkill', () => {
  it('registers every reference the guide points to', () => {
    const resources = Object.keys(LobeHubSkill.resources ?? {});
    const contents = [
      LobeHubSkill.content,
      ...Object.values(LobeHubSkill.resources ?? {}).map((r) => r.content),
    ];

    for (const path of contents.flatMap((text) => referencedPaths(text ?? ''))) {
      expect(resources, `${path} is referenced but not registered`).toContain(path);
    }
  });

  it('activates for MCP connector requests and documents them', () => {
    expect(LobeHubSkill.description).toContain('MCP servers / connectors');
    expect(LobeHubSkill.content).toContain('references/connector');
  });

  it('provides task commands as a platform reference', () => {
    expect(LobeHubSkill.content).toContain('references/task');
    expect(LobeHubSkill.resources?.['references/task']?.content).toContain('lh task complete <id>');
  });

  it('documents the agent character card and how to generate it', () => {
    const characterCard = LobeHubSkill.resources?.['references/character-card']?.content;

    expect(characterCard).toContain('personaTraits');
    expect(characterCard).toContain('characterSheet');
    expect(LobeHubSkill.resources?.['references/agent']?.content).toContain(
      'references/character-card',
    );
  });

  it('documents workspace scope in the guide', () => {
    expect(LobeHubSkill.content).toContain('`lh workspace`');
    expect(LobeHubSkill.content).toContain('references/workspace');
  });
});
