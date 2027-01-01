import { describe, expect, it, vi } from 'vitest';

import type { AgentSkillErrorCode } from '../types';
import { SkillAuthoringRuntime, type SkillAuthoringService } from './authoring';

const registryError = (code: AgentSkillErrorCode, message: string) =>
  Object.assign(new Error(message), { code });

const createService = (overrides: Partial<SkillAuthoringService> = {}) =>
  ({
    createSkill: vi.fn(async () => ({
      description: 'Weekly report',
      files: ['scripts/collect.py'],
      id: 'skill-1',
      name: 'weekly-report',
      version: 1,
    })),
    getSkill: vi.fn(async () => ({
      body: '## Steps\nRun scripts/collect.py',
      description: 'Weekly report',
      files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
      id: 'skill-1',
      name: 'weekly-report',
      version: 2,
      versions: [
        { note: 'add collector', version: 2 },
        { note: null, version: 1 },
      ],
    })),
    listSkills: vi.fn(async () => [
      { description: 'Weekly report', id: 'skill-1', name: 'weekly-report', version: 2 },
    ]),
    updateSkill: vi.fn(async () => ({
      description: 'Weekly report',
      files: [],
      id: 'skill-1',
      name: 'weekly-report',
      version: 3,
    })),
    ...overrides,
  }) satisfies SkillAuthoringService;

const context = { agentId: 'agent-1', operationId: 'op-1' };

describe('SkillAuthoringRuntime', () => {
  describe('createSkill', () => {
    it('creates the skill for the context agent with an agent origin', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        {
          body: '## Steps',
          description: 'Weekly report',
          files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
          name: 'weekly-report',
          note: 'first version',
          summary: 'what changes for you',
        },
        context,
      );

      expect(service.createSkill).toHaveBeenCalledWith({
        agentId: 'agent-1',
        body: '## Steps',
        description: 'Weekly report',
        files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
        name: 'weekly-report',
        note: 'first version',
        summary: 'what changes for you',
        origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
      });
      expect(result.success).toBe(true);
      expect(result.content).toBe(
        'Created skill "weekly-report" (version 1, id: skill-1) with SKILL.md, scripts/collect.py.',
      );
      expect(result.state).toEqual({
        agentId: 'agent-1',
        files: ['scripts/collect.py'],
        id: 'skill-1',
        name: 'weekly-report',
        version: 1,
      });
    });

    it('omits operationId from the origin when the run has none', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      await runtime.createSkill(
        { body: 'b', description: 'd', name: 'n', note: 'why', summary: 'what changes for you' },
        { agentId: 'agent-1' },
      );

      expect(service.createSkill).toHaveBeenCalledWith(
        expect.objectContaining({ origin: { agentId: 'agent-1', kind: 'agent' } }),
      );
    });

    it('names the missing required arguments instead of failing on them', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        {
          body: '## Steps',
          description: '   ',
          note: 'first version',
          summary: 'what changes for you',
        } as never,
        context,
      );

      expect(result.success).toBe(false);
      expect(result.error.type).toBe('INVALID');
      expect(result.content).toContain('Pass name, description:');
      expect(result.content).not.toContain('trim');
      expect(service.createSkill).not.toHaveBeenCalled();
    });

    it('treats a non-string name as missing', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        {
          body: 'b',
          description: 'd',
          name: 42,
          note: 'why',
          summary: 'what changes for you',
        } as never,
        context,
      );

      expect(result.error.type).toBe('INVALID');
      expect(result.content).toContain('Pass name:');
      expect(service.createSkill).not.toHaveBeenCalled();
    });

    it('refuses without an agent in context', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        { body: 'b', description: 'd', name: 'n', note: 'why', summary: 'what changes for you' },
        {},
      );

      expect(result.success).toBe(false);
      expect(result.error.type).toBe('AGENT_NOT_FOUND');
      expect(service.createSkill).not.toHaveBeenCalled();
    });

    it('asks for the skill name as a Markdown link to its page', async () => {
      const service = createService({
        createSkill: vi.fn(async () => ({
          description: 'Weekly report',
          files: [],
          id: 'skill-1',
          name: 'weekly-report',
          url: 'https://app.lobehub.com/acme/skill/skill-1',
          version: 1,
        })),
      });
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        {
          body: 'b',
          description: 'd',
          name: 'weekly-report',
          note: 'n',
          summary: 'what changes for you',
        },
        context,
      );

      expect(result.content).toContain(
        '[weekly-report](https://app.lobehub.com/acme/skill/skill-1)',
      );
      expect(result.content).not.toContain('include this link');
    });
  });

  describe('registry errors', () => {
    it('hands a stale update the latest text instead of sending it to read again', async () => {
      const latest = { content: '# Log\n- theirs', path: 'learnings/LOG.md', version: 7 };
      const update = (value: object) =>
        new SkillAuthoringRuntime(
          createService({
            updateSkill: vi.fn(async () => {
              throw Object.assign(registryError('STALE', 'The skill changed.'), { latest: value });
            }),
          }),
        ).updateSkill({ body: 'b', name: 'x', note: 'why', summary: 'what changes' }, context);

      const result = await update(latest);
      expect(result.error).toEqual({ message: 'The skill changed.', type: 'STALE' });
      expect(result.content).toContain('with baseVersion 7');
      expect(result.content).toContain(
        '<latest path="learnings/LOG.md" version="7">\n# Log\n- theirs\n</latest>',
      );
      expect(result.content).not.toContain('Call getSkill again');

      // Too long to repeat: back to reading the skill.
      const long = await update({ ...latest, content: 'x'.repeat(30_001) });
      expect(long.content).toContain('Call getSkill again');
    });

    it.each<[AgentSkillErrorCode, string, string]>([
      ['AGENT_NOT_FOUND', 'Agent not found: agent-1', 'agent of this conversation'],
      [
        'FORBIDDEN',
        "Only the agent's creator or a workspace owner can change this agent's skills.",
        'tell the user instead of retrying',
      ],
      ['INVALID', 'Invalid skill name', 'Fix the arguments'],
      ['NAME_TAKEN', 'This agent already has a skill named "x"', 'updateSkill instead'],
      ['NOT_FOUND', 'This agent has no skill named "x".', 'Call listSkills'],
      ['STALE', 'The skill changed since version 1', 'Call getSkill again'],
    ])('%s carries its code and a recovery hint', async (code, message, hint) => {
      const service = createService({
        createSkill: vi.fn(async () => {
          throw registryError(code, message);
        }),
        updateSkill: vi.fn(async () => {
          throw registryError(code, message);
        }),
      });
      const runtime = new SkillAuthoringRuntime(service);

      const created = await runtime.createSkill(
        { body: 'b', description: 'd', name: 'x', note: 'why', summary: 'what changes for you' },
        context,
      );
      const updated = await runtime.updateSkill(
        { body: 'b', name: 'x', note: 'why', summary: 'what changes for you' },
        context,
      );

      for (const result of [created, updated]) {
        expect(result.success).toBe(false);
        expect(result.error).toEqual({ message, type: code });
        expect(result.content).toContain(message);
        expect(result.content).toContain(hint);
      }
    });

    it('reports an unexpected failure by its message', async () => {
      const runtime = new SkillAuthoringRuntime(
        createService({
          listSkills: vi.fn(async () => {
            throw new Error('connection reset');
          }),
        }),
      );

      const result = await runtime.listSkills({}, context);

      expect(result).toEqual({
        content: 'connection reset',
        error: { message: 'connection reset', type: 'SkillRegistryError' },
        success: false,
      });
    });
  });

  describe('listSkills', () => {
    it('lists the agent skills', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.listSkills({}, context);

      expect(service.listSkills).toHaveBeenCalledWith({ agentId: 'agent-1' });
      expect(result.content).toBe(
        'This agent has 1 skill:\n- weekly-report (v2, id: skill-1): Weekly report',
      );
      expect(result.state).toEqual({
        skills: [
          { description: 'Weekly report', id: 'skill-1', name: 'weekly-report', version: 2 },
        ],
      });
    });

    it('says so when the agent has no skills', async () => {
      const runtime = new SkillAuthoringRuntime(
        createService({ listSkills: vi.fn(async () => []) }),
      );

      const result = await runtime.listSkills({}, context);

      expect(result.success).toBe(true);
      expect(result.content).toContain('no skills yet');
      expect(result.state).toEqual({ skills: [] });
    });
  });

  describe('getSkill', () => {
    it('returns the body, every file and the versions', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.getSkill({ name: 'weekly-report' }, context);

      expect(service.getSkill).toHaveBeenCalledWith({
        agentId: 'agent-1',
        id: undefined,
        name: 'weekly-report',
      });
      expect(result.content).toContain('<skill name="weekly-report" id="skill-1" version="2">');
      expect(result.content).toContain('Run scripts/collect.py');
      expect(result.content).toContain('<file path="scripts/collect.py">\nprint(1)\n</file>');
      expect(result.content).toContain('v2: add collector');
      expect(result.content).toContain('baseVersion 2');
      expect(result.state).toEqual({
        files: ['scripts/collect.py'],
        id: 'skill-1',
        name: 'weekly-report',
        version: 2,
        versions: [
          { note: 'add collector', version: 2 },
          { note: null, version: 1 },
        ],
      });
    });

    it('needs a name or an id', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.getSkill({}, context);

      expect(result.success).toBe(false);
      expect(result.error.type).toBe('INVALID');
      expect(service.getSkill).not.toHaveBeenCalled();
    });
  });

  describe('updateSkill', () => {
    const updateLarge = async (count: number, path: string) => {
      const service = createService({
        updateSkill: vi.fn(async () => ({
          description: 'Weekly report',
          files: Array.from({ length: count }, (_, i) => `notes/${i}.md`),
          id: 'skill-1',
          name: 'weekly-report',
          version: 3,
        })),
      });
      const { content } = await new SkillAuthoringRuntime(service).updateSkill(
        {
          files: { upsert: [{ content: 'text', path }] },
          name: 'weekly-report',
          note: 'why',
          summary: 'what changes for you',
        },
        context,
      );
      return content;
    };

    it('points to documents when notes are added to a skill of many files', async () => {
      const content = await updateLarge(26, 'notes/run-74.md');

      expect(content).toContain('it now has SKILL.md and 26 other files.');
      expect(content).toContain('in a document (createDocument) or a knowledge base');
    });

    it.each([
      ['the skill is small', 25, 'notes/run-74.md'],
      ['a script is written', 26, 'scripts/check.py'],
      ['the update ledger is written', 26, 'learnings/LOG.md'],
    ])('does not point to documents when %s', async (_, count, path) => {
      expect(await updateLarge(count, path)).not.toContain('createDocument');
    });

    it('publishes the next version with the agent origin', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.updateSkill(
        {
          baseVersion: 2,
          files: { remove: ['scripts/collect.py'] },
          name: 'weekly-report',
          note: 'drop collector',
          summary: 'what changes for you',
        },
        context,
      );

      expect(service.updateSkill).toHaveBeenCalledWith({
        agentId: 'agent-1',
        baseVersion: 2,
        files: { remove: ['scripts/collect.py'] },
        name: 'weekly-report',
        note: 'drop collector',
        summary: 'what changes for you',
        origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
      });
      expect(result.content).toBe(
        'Updated skill "weekly-report" to version 3; it now has SKILL.md only.',
      );
      expect(result.state).toEqual({
        agentId: 'agent-1',
        files: [],
        id: 'skill-1',
        name: 'weekly-report',
        version: 3,
      });
    });

    it('links the updated skill by name', async () => {
      const service = createService({
        updateSkill: vi.fn(async () => ({
          description: 'Weekly report',
          files: [],
          id: 'skill-1',
          name: 'weekly-report',
          url: 'https://app.lobehub.com/acme/skill/skill-1',
          version: 3,
        })),
      });
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.updateSkill(
        { baseVersion: 2, name: 'weekly-report', note: 'n', summary: 'what changes for you' },
        context,
      );

      expect(result.content).toContain(
        '[weekly-report](https://app.lobehub.com/acme/skill/skill-1)',
      );
    });

    it('needs a note on create too', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.createSkill(
        { body: 'b', description: 'd', name: 'x' } as never,
        context,
      );

      expect(result.success).toBe(false);
      expect(result.error.type).toBe('INVALID');
      expect(result.content).toContain('note: ');
      expect(service.createSkill).not.toHaveBeenCalled();
    });

    it('needs a note: the reason the version exists', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.updateSkill({ body: 'b', name: 'x' } as never, context);

      expect(result.success).toBe(false);
      expect(result.error.type).toBe('INVALID');
      expect(result.content).toContain('note: ');
      expect(service.updateSkill).not.toHaveBeenCalled();
    });

    it('needs a summary: what the user reads in the version history', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.updateSkill({ body: 'b', name: 'x', note: 'why' }, context);

      expect(result.success).toBe(false);
      expect(result.content).toContain('Pass summary: ');
      expect(result.content).not.toContain('note: ');
      expect(service.updateSkill).not.toHaveBeenCalled();
    });

    it('needs a name or an id', async () => {
      const service = createService();
      const runtime = new SkillAuthoringRuntime(service);

      const result = await runtime.updateSkill({ body: 'b' } as never, context);

      expect(result.error.type).toBe('INVALID');
      expect(service.updateSkill).not.toHaveBeenCalled();
    });
  });
});
