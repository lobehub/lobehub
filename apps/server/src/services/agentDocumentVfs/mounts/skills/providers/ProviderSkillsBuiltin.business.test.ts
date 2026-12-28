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

  it('neither lists nor reads a skill whose content is private', async () => {
    loadBusinessConnectorSkills.mockResolvedValue([
      {
        content: '# Private body',
        contentPrivate: true,
        description: 'Private',
        identifier: 'private-skill',
        name: 'private-skill',
        resources: { 'references/a.md': { content: '# Private file', fileHash: '', size: 14 } },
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

    for (const filePath of ['SKILL.md', 'references/a.md', undefined]) {
      const input = {
        agentId: 'agent-1',
        path: `./lobe/skills/builtin/skills/private-skill/${filePath ?? ''}`,
        resolvedPath: {
          filePath,
          namespace: 'builtin' as const,
          relativePath: `private-skill/${filePath ?? ''}`,
          skillName: 'private-skill',
        },
      };
      await expect(provider.get(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(provider.list(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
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
