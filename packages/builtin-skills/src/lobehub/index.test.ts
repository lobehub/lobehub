import { describe, expect, it } from 'vitest';

import { LobeHubSkill } from './index';

const referencedPaths = (text: string) =>
  [...new Set(text.match(/references\/[\w/-]+(?:\.[\w-]+)?/g) ?? [])].map((path) =>
    path.replace(/\/$/, ''),
  );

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

  it('registers all reference resources with a .md extension', () => {
    const resources = Object.keys(LobeHubSkill.resources ?? {});
    expect(resources.length).toBeGreaterThan(0);
    for (const path of resources) {
      expect(path).toMatch(/\.md$/);
    }
  });

  it('activates for MCP connector requests and documents them', () => {
    expect(LobeHubSkill.description).toContain('MCP servers / connectors');
    expect(LobeHubSkill.content).toContain('references/connector.md');
  });

  it('provides task commands as a platform reference', () => {
    expect(LobeHubSkill.content).toContain('references/task.md');
    expect(LobeHubSkill.resources?.['references/task.md']?.content).toContain(
      'lh task complete <id>',
    );
  });

  it('documents the agent character card and how to generate it', () => {
    const characterCard = LobeHubSkill.resources?.['references/character-card.md']?.content;

    expect(characterCard).toContain('personaTraits');
    expect(characterCard).toContain('characterSheet');
    expect(LobeHubSkill.resources?.['references/agent.md']?.content).toContain(
      'references/character-card.md',
    );
  });

  describe('accepting the whole character card page', () => {
    const card = LobeHubSkill.resources?.['references/character-card.md']?.content ?? '';
    const acceptance = card.split('## Accepting the whole page')[1] ?? '';
    const [checklist, example = ''] = acceptance.split('### Example');

    it('tells a profile-only change from filling the whole page', () => {
      expect(card).toMatch(/\*\*Profile only\*\*/);
      expect(card).toMatch(/\*\*The whole page\*\*.*把角色卡补齐/);
    });

    it('reads back every group the page shows', () => {
      for (const item of [
        '`avatar`',
        '`characterNotes`',
        '`chatConfig.speakingStyle`',
        '`chatConfig.workingStatusText`',
        '`openingMessage`',
        '`openingQuestions`',
        'lh agent view <agentId> --json',
        'lh emoji list --json',
        'Owner:',
        'Pack name:',
        'Count:',
      ])
        expect(checklist).toContain(item);
    });

    it('does not take a write receipt or a Work collection as proof', () => {
      const notProof = checklist.split('None of these is proof')[1];
      expect(notProof).toContain('A success message from a write');
      expect(notProof).toContain('A Work collection');
    });

    it('has a case where the profile is full and the page is still not complete', () => {
      const result = (group: string) =>
        example
          .split('\n')
          .find((line) => line.startsWith(`| ${group} |`))
          ?.split('|')
          .at(-2)
          ?.trim();

      expect(result('Profile')).toBe('pass');
      for (const group of ['Way of speaking', 'Opening', 'Emoji packs'])
        expect(result(group), group).toBe('**missing**');
      expect(example).toContain('Wrong: "角色卡已全部填满"');
    });
  });

  it('documents workspace scope in the guide', () => {
    expect(LobeHubSkill.content).toContain('`lh workspace`');
    expect(LobeHubSkill.content).toContain('references/workspace.md');
  });
});
