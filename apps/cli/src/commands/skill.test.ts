import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { detectSourceType, registerSkillCommand } from './skill';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: {
    agentSkills: {
      create: { mutate: vi.fn() },
      delete: { mutate: vi.fn() },
      getById: { query: vi.fn() },
      importFromGitHub: { mutate: vi.fn() },
      importFromMarket: { mutate: vi.fn() },
      importFromUrl: { mutate: vi.fn() },
      list: { query: vi.fn() },
      listResources: { query: vi.fn() },
      readResource: { query: vi.fn() },
      search: { query: vi.fn() },
      update: { mutate: vi.fn() },
    },
    workspace: { getById: { query: vi.fn(async () => ({ slug: 'team' })) } },
  },
}));

const { getTrpcClient: mockGetTrpcClient } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
}));

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../api/workspace', () => ({ resolveWorkspaceId: () => 'ws_1' }));
vi.mock('../settings/webUrl', () => ({ resolveWebUrl: () => 'https://lobe.test' }));
describe('skill command', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    for (const method of Object.values(mockTrpcClient.agentSkills)) {
      for (const fn of Object.values(method)) {
        (fn as ReturnType<typeof vi.fn>).mockReset();
      }
    }
  });

  afterEach(() => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    registerSkillCommand(program);
    return program;
  }

  describe('list', () => {
    it('should display skills in table format', async () => {
      mockTrpcClient.agentSkills.list.query.mockResolvedValue({
        data: [
          {
            description: 'A skill',
            id: 's1',
            identifier: 'test-skill',
            name: 'Test Skill',
            source: 'user',
          },
        ],
        total: 1,
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'list']);

      expect(consoleSpy).toHaveBeenCalledTimes(2); // header + 1 row
      expect(consoleSpy.mock.calls[0][0]).toContain('ID');
    });

    it('should output JSON when --json flag is used', async () => {
      const items = [{ id: 's1', name: 'Test' }];
      mockTrpcClient.agentSkills.list.query.mockResolvedValue({ data: items, total: items.length });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'list', '--json']);

      expect(consoleSpy).toHaveBeenCalledWith(
        JSON.stringify([{ ...items[0], url: 'https://lobe.test/team/skills/s1' }], null, 2),
      );
    });

    it('should filter by source', async () => {
      mockTrpcClient.agentSkills.list.query.mockResolvedValue({ data: [], total: 0 });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'list', '--source', 'builtin']);

      expect(mockTrpcClient.agentSkills.list.query).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'builtin' }),
      );
    });

    it('should reject invalid source', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'list', '--source', 'invalid']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Invalid source'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should show message when no skills found', async () => {
      mockTrpcClient.agentSkills.list.query.mockResolvedValue({ data: [], total: 0 });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'list']);

      expect(consoleSpy).toHaveBeenCalledWith('No skills found.');
    });
  });

  describe('view', () => {
    it('should display skill details', async () => {
      mockTrpcClient.agentSkills.getById.query.mockResolvedValue({
        content: 'Skill content here',
        description: 'A test skill',
        id: 's1',
        name: 'Test Skill',
        source: 'user',
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'view', 's1']);

      expect(mockTrpcClient.agentSkills.getById.query).toHaveBeenCalledWith({ id: 's1' });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Test Skill'));
    });

    it('should exit when not found', async () => {
      mockTrpcClient.agentSkills.getById.query.mockResolvedValue(null);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'view', 'nonexistent']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('not found'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('create', () => {
    it('should create a skill', async () => {
      mockTrpcClient.agentSkills.create.mutate.mockResolvedValue({ id: 'new-skill' });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'skill',
        'create',
        '--name',
        'My Skill',
        '--description',
        'A skill',
        '--content',
        'Do something',
      ]);

      expect(mockTrpcClient.agentSkills.create.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'Do something',
          description: 'A skill',
          name: 'My Skill',
        }),
      );
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('new-skill'));
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('https://lobe.test/team/skills/new-skill'),
      );
    });
  });

  describe('edit', () => {
    it('should update skill content', async () => {
      mockTrpcClient.agentSkills.update.mutate.mockResolvedValue({});

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'edit', 's1', '--content', 'updated']);

      expect(mockTrpcClient.agentSkills.update.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'updated', id: 's1' }),
      );
    });

    it('should exit when no changes specified', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'edit', 's1']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('No changes'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('delete', () => {
    it('should delete with --yes', async () => {
      mockTrpcClient.agentSkills.delete.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'delete', 's1', '--yes']);

      expect(mockTrpcClient.agentSkills.delete.mutate).toHaveBeenCalledWith({ id: 's1' });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Deleted skill'));
      expect(exitSpy).not.toHaveBeenCalled();
    });

    it('should fail instead of reporting a delete that removed nothing', async () => {
      // Older servers return nothing for an id they could not find.
      for (const result of [{ success: false }, undefined]) {
        mockTrpcClient.agentSkills.delete.mutate.mockResolvedValueOnce(result);

        const program = createProgram();
        await program.parseAsync(['node', 'test', 'skill', 'delete', 'missing', '--yes']);
      }

      expect(exitSpy).toHaveBeenCalledTimes(2);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(consoleSpy).not.toHaveBeenCalledWith(expect.stringContaining('Deleted skill'));
    });
  });

  describe('search', () => {
    it('should search skills', async () => {
      mockTrpcClient.agentSkills.search.query.mockResolvedValue({
        data: [{ description: 'A skill', id: 's1', name: 'Found Skill' }],
        total: 1,
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'search', 'test']);

      expect(mockTrpcClient.agentSkills.search.query).toHaveBeenCalledWith({ query: 'test' });
      expect(consoleSpy).toHaveBeenCalledTimes(2); // header + 1 row
    });

    it('should show message when no results', async () => {
      mockTrpcClient.agentSkills.search.query.mockResolvedValue({ data: [], total: 0 });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'search', 'nothing']);

      expect(consoleSpy).toHaveBeenCalledWith('No skills found.');
    });
  });

  describe('install', () => {
    it('should install from GitHub URL', async () => {
      mockTrpcClient.agentSkills.importFromGitHub.mutate.mockResolvedValue({
        skill: { id: 'imported', name: 'GH Skill' },
        status: 'created',
      });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'skill',
        'install',
        'https://github.com/user/repo',
      ]);

      expect(mockTrpcClient.agentSkills.importFromGitHub.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ gitUrl: 'https://github.com/user/repo' }),
      );
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Installed'));
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('https://lobe.test/team/skills/imported'),
      );
    });

    it('should install from GitHub shorthand (owner/repo)', async () => {
      mockTrpcClient.agentSkills.importFromGitHub.mutate.mockResolvedValue({
        skill: { id: 'imported', name: 'GH Skill' },
        status: 'created',
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'install', 'lobehub/skill-repo']);

      expect(mockTrpcClient.agentSkills.importFromGitHub.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ gitUrl: 'https://github.com/lobehub/skill-repo' }),
      );
    });

    it('should install from GitHub with --branch', async () => {
      mockTrpcClient.agentSkills.importFromGitHub.mutate.mockResolvedValue({
        skill: { id: 'imported' },
      });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'skill',
        'install',
        'lobehub/skill-repo',
        '--branch',
        'dev',
      ]);

      expect(mockTrpcClient.agentSkills.importFromGitHub.mutate).toHaveBeenCalledWith({
        branch: 'dev',
        gitUrl: 'https://github.com/lobehub/skill-repo',
      });
    });

    it('should install from ZIP URL', async () => {
      mockTrpcClient.agentSkills.importFromUrl.mutate.mockResolvedValue({ skill: { id: 'zip1' } });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'skill',
        'install',
        'https://example.com/skill.zip',
      ]);

      expect(mockTrpcClient.agentSkills.importFromUrl.mutate).toHaveBeenCalledWith({
        url: 'https://example.com/skill.zip',
      });
    });

    it('should install from marketplace by identifier', async () => {
      mockTrpcClient.agentSkills.importFromMarket.mutate.mockResolvedValue({
        skill: { id: 'mk1' },
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'install', 'some-skill']);

      expect(mockTrpcClient.agentSkills.importFromMarket.mutate).toHaveBeenCalledWith({
        identifier: 'some-skill',
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('some-skill'));
    });

    it('should work with alias "i"', async () => {
      mockTrpcClient.agentSkills.importFromMarket.mutate.mockResolvedValue({
        skill: { id: 'mk1' },
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'i', 'some-skill']);

      expect(mockTrpcClient.agentSkills.importFromMarket.mutate).toHaveBeenCalledWith({
        identifier: 'some-skill',
      });
    });
  });

  describe('detectSourceType', () => {
    it('should detect GitHub URLs', () => {
      expect(detectSourceType('https://github.com/user/repo')).toBe('github');
      expect(detectSourceType('http://github.com/user/repo')).toBe('github');
    });

    it('should detect GitHub shorthand', () => {
      expect(detectSourceType('lobehub/skill-repo')).toBe('github');
      expect(detectSourceType('user/repo-name')).toBe('github');
    });

    it('should detect ZIP/other URLs', () => {
      expect(detectSourceType('https://example.com/skill.zip')).toBe('url');
      expect(detectSourceType('https://cdn.example.com/pkg')).toBe('url');
    });

    it('should detect marketplace identifiers', () => {
      expect(detectSourceType('my-skill')).toBe('market');
      expect(detectSourceType('some-cool-skill')).toBe('market');
    });
  });

  describe('resources', () => {
    it('should list resources', async () => {
      mockTrpcClient.agentSkills.listResources.query.mockResolvedValue([
        { name: 'file.txt', size: 1024, type: 'text' },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'resources', 's1']);

      expect(mockTrpcClient.agentSkills.listResources.query).toHaveBeenCalledWith({ id: 's1' });
      expect(consoleSpy).toHaveBeenCalledTimes(2); // header + 1 row
    });

    it('should show message when no resources', async () => {
      mockTrpcClient.agentSkills.listResources.query.mockResolvedValue([]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'resources', 's1']);

      expect(consoleSpy).toHaveBeenCalledWith('No resources found.');
    });
  });

  describe('read-resource', () => {
    it('should output resource content', async () => {
      mockTrpcClient.agentSkills.readResource.query.mockResolvedValue({
        content: 'file contents here',
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'read-resource', 's1', 'file.txt']);

      expect(mockTrpcClient.agentSkills.readResource.query).toHaveBeenCalledWith({
        id: 's1',
        path: 'file.txt',
      });
      expect(stdoutSpy).toHaveBeenCalledWith('file contents here');
    });

    it('should exit when resource not found', async () => {
      mockTrpcClient.agentSkills.readResource.query.mockResolvedValue(null);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'skill', 'read-resource', 's1', 'missing.txt']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('not found'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });
});
