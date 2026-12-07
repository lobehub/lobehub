// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/business/server/connectorSkills', () => ({
  businessConnectorSkills: [
    {
      content: '# Example CLI body',
      description: 'Work with Example through its CLI connector',
      identifier: 'example-cli',
      name: 'example-cli',
      source: 'builtin',
    },
  ],
}));

const { ProviderSkillsBuiltin } = await import('./ProviderSkillsBuiltin');

describe('ProviderSkillsBuiltin — business connector skills', () => {
  it('lists and reads a business connector skill like a builtin one', async () => {
    const provider = new ProviderSkillsBuiltin();

    const root = await provider.list({
      agentId: 'agent-1',
      path: './lobe/skills/builtin/skills',
      resolvedPath: { namespace: 'builtin', relativePath: '' },
    });
    expect(root.some((node) => node.name === 'example-cli' && node.type === 'directory')).toBe(
      true,
    );

    const skillMd = await provider.get({
      agentId: 'agent-1',
      path: './lobe/skills/builtin/skills/example-cli/SKILL.md',
      resolvedPath: {
        filePath: 'SKILL.md',
        namespace: 'builtin',
        relativePath: 'example-cli/SKILL.md',
        skillName: 'example-cli',
      },
    });
    expect(skillMd.content).toBe('# Example CLI body');
  });
});
