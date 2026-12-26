import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillRegistryService } from './agentSkillRegistry';

const { createSkill, updateSkill } = vi.hoisted(() => ({
  createSkill: vi.fn(),
  updateSkill: vi.fn(),
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    agentSkillRegistry: {
      createSkill: { mutate: createSkill },
      getSkill: { query: vi.fn() },
      listSkills: { query: vi.fn() },
      updateSkill: { mutate: updateSkill },
    },
  },
}));

const trpcError = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });

describe('agentSkillRegistryService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends only the operation id of the origin', async () => {
    createSkill.mockResolvedValue({ files: [], id: 's', name: 'n', version: 1 });

    await agentSkillRegistryService.createSkill({
      agentId: 'agent-1',
      body: 'b',
      description: 'd',
      name: 'n',
      note: 'why',
      origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
    });

    expect(createSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      body: 'b',
      description: 'd',
      name: 'n',
      note: 'why',
      operationId: 'op-1',
    });
  });

  it.each([
    ['CONFLICT', 'NAME_TAKEN'],
    ['FORBIDDEN', 'FORBIDDEN'],
    ['PRECONDITION_FAILED', 'STALE'],
    ['NOT_FOUND', 'NOT_FOUND'],
    ['BAD_REQUEST', 'INVALID'],
  ])('maps tRPC %s back to the registry code %s', async (trpcCode, registryCode) => {
    updateSkill.mockRejectedValue(trpcError(trpcCode, 'refused'));

    await expect(
      agentSkillRegistryService.updateSkill({
        agentId: 'agent-1',
        body: 'b',
        name: 'n',
        note: 'why',
      }),
    ).rejects.toMatchObject({ code: registryCode, message: 'refused' });
  });
});
