import { describe, expect, it, vi } from 'vitest';

import type { SkillRegistryService } from './index';
import { createSkillAuthoringService } from './skillAuthoring';

const LEARNING_LOG_PATH = 'learnings/LOG.md';

/**
 * Just enough of the registry for the authoring view: writes land on a fixed
 * skill, and the resource work stays the registry's own business.
 */
const createRegistry = () => {
  const created = {
    description: 'd',
    id: 'skl_1',
    latestVersion: 1,
    name: 'weekly-report',
    resources: {},
  };
  const createAgentSkill = vi.fn(async (_params: { files?: { path: string }[] }) => created);
  const updateAgentSkill = vi.fn(async (_params: { note?: string }) => created);
  const service = {
    buildSkillPageUrl: vi.fn(async () => undefined),
    createAgentSkill,
    updateAgentSkill,
  } as unknown as SkillRegistryService;

  return { createAgentSkill, service, updateAgentSkill };
};

describe('createSkillAuthoringService', () => {
  it('starts every new skill with a self-update ledger', async () => {
    const { createAgentSkill, service } = createRegistry();

    await createSkillAuthoringService(service).createSkill({
      agentId: 'agent-1',
      body: '# body',
      description: 'd',
      name: 'weekly-report',
      note: 'first version',
    });

    const files = createAgentSkill.mock.calls[0][0].files ?? [];
    expect(files.map(({ path }) => path)).toContain(LEARNING_LOG_PATH);
  });

  it('keeps a ledger the author wrote itself', async () => {
    const { createAgentSkill, service } = createRegistry();
    const own = { content: 'mine', path: LEARNING_LOG_PATH };

    await createSkillAuthoringService(service).createSkill({
      agentId: 'agent-1',
      body: '# body',
      description: 'd',
      files: [own],
      name: 'weekly-report',
      note: 'first version',
    });

    expect(createAgentSkill.mock.calls[0][0].files).toEqual([own]);
  });

  it('records the change type in the version origin and leaves the note as written', async () => {
    const { service, updateAgentSkill } = createRegistry();

    await createSkillAuthoringService(service).updateSkill({
      agentId: 'agent-1',
      changeType: 'generalize',
      name: 'weekly-report',
      note: 'merged two rules',
      origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
    });

    expect(updateAgentSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        note: 'merged two rules',
        origin: {
          agentId: 'agent-1',
          changeType: 'generalize',
          kind: 'agent',
          operationId: 'op-1',
        },
      }),
    );
  });

  it('leaves the note alone when the update names no change type', async () => {
    const { service, updateAgentSkill } = createRegistry();

    await createSkillAuthoringService(service).updateSkill({
      agentId: 'agent-1',
      name: 'weekly-report',
      note: 'typo',
    });

    expect(updateAgentSkill).toHaveBeenCalledWith(expect.objectContaining({ note: 'typo' }));
  });
});
