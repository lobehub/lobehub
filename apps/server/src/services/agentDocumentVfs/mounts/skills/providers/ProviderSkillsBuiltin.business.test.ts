// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadBusinessConnectorSkills = vi.hoisted(() => vi.fn());

vi.mock('@/business/server/connectorSkills', () => ({ loadBusinessConnectorSkills }));

beforeEach(() => {
  loadBusinessConnectorSkills.mockResolvedValue([
    {
      content: '# Example CLI body',
      description: 'Work with Example through its CLI connector',
      identifier: 'example-cli',
      name: 'example-cli',
      source: 'builtin',
    },
  ]);
});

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

  it('hides a private skill from the file view', async () => {
    loadBusinessConnectorSkills.mockResolvedValue([
      {
        content: 'internal steps',
        contentPrivate: true,
        description: 'Private',
        identifier: 'private-skill',
        name: 'private-skill',
        source: 'builtin',
      },
    ]);
    const provider = new ProviderSkillsBuiltin();

    const root = await provider.list({
      agentId: 'agent-1',
      path: './lobe/skills/builtin/skills',
      resolvedPath: { namespace: 'builtin', relativePath: '' },
    });
    expect(root.some((node) => node.name === 'private-skill')).toBe(false);

    await expect(
      provider.get({
        agentId: 'agent-1',
        path: './lobe/skills/builtin/skills/private-skill/SKILL.md',
        resolvedPath: {
          filePath: 'SKILL.md',
          namespace: 'builtin',
          relativePath: 'private-skill/SKILL.md',
          skillName: 'private-skill',
        },
      }),
    ).rejects.toThrow('not found');
  });

  it('still lists the builtin skills when the business load fails', async () => {
    loadBusinessConnectorSkills.mockRejectedValueOnce(new Error('down'));

    const root = await new ProviderSkillsBuiltin().list({
      agentId: 'agent-1',
      path: './lobe/skills/builtin/skills',
      resolvedPath: { namespace: 'builtin', relativePath: '' },
    });
    expect(root.length).toBeGreaterThan(0);
    expect(root.some((node) => node.name === 'example-cli')).toBe(false);
  });
});
