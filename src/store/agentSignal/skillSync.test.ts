import { beforeEach, describe, expect, it, vi } from 'vitest';

import { revalidateReplica } from '@/libs/replica';
import { invalidateDocumentMutation } from '@/services/document/invalidation';
import {
  agentOwnedSkillDetailResource,
  agentOwnedSkillListResource,
} from '@/store/agentOwnedSkill/projection';

import type { AgentSignalReceiptView } from './projection';
import { findReceiptSkillChanges, syncReceiptSkillChanges } from './skillSync';

vi.mock('@/libs/replica', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  revalidateReplica: vi.fn(async () => undefined),
}));
vi.mock('@/services/document/invalidation', () => ({
  invalidateDocumentMutation: vi.fn(async () => undefined),
}));

const receipt = (overrides: Partial<AgentSignalReceiptView>): AgentSignalReceiptView =>
  ({
    agentId: 'agt_1',
    createdAt: 1,
    detail: '',
    id: 'rcpt_1',
    kind: 'skill',
    sourceId: 'src_1',
    sourceType: 'agent.nightly_review',
    status: 'applied',
    title: '',
    ...overrides,
  }) as AgentSignalReceiptView;

const registryCreate = receipt({
  id: 'rcpt_create',
  target: { id: 'skl_new', title: 'Release notes', type: 'skill' },
});

describe('findReceiptSkillChanges', () => {
  it('reports skill receipts that arrived now, not the ones already shown', () => {
    const shown = receipt({
      id: 'rcpt_shown',
      target: { id: 'skl_old', title: 'Old', type: 'skill' },
    });

    expect(findReceiptSkillChanges([shown], [registryCreate, shown])).toEqual({
      agentIds: ['agt_1'],
      registrySkills: [{ agentId: 'agt_1', skillId: 'skl_new' }],
    });
  });

  it('takes the refined registry skill from the receipt metadata', () => {
    const refine = receipt({
      id: 'rcpt_refine',
      metadata: { skillId: 'skl_refined', skillVersion: 3 } as never,
      status: 'updated',
    });

    expect(findReceiptSkillChanges([], [refine]).registrySkills).toEqual([
      { agentId: 'agt_1', skillId: 'skl_refined' },
    ]);
  });

  it('refreshes a legacy document skill’s agent without a registry detail', () => {
    const legacy = receipt({
      id: 'rcpt_legacy',
      target: { documentId: 'docs_1', title: 'Legacy', type: 'skill' },
    });

    expect(findReceiptSkillChanges([], [legacy])).toEqual({
      agentIds: ['agt_1'],
      registrySkills: [],
    });
  });

  it('ignores memory receipts and writes that did not land', () => {
    const memory = receipt({
      id: 'rcpt_memory',
      kind: 'memory',
      target: { title: 'M', type: 'memory' },
    });
    const failed = receipt({ ...registryCreate, id: 'rcpt_failed', status: 'failed' });
    const proposed = receipt({ ...registryCreate, id: 'rcpt_proposed', status: 'proposed' });

    expect(findReceiptSkillChanges([], [memory, failed, proposed])).toEqual({
      agentIds: [],
      registrySkills: [],
    });
  });
});

describe('syncReceiptSkillChanges', () => {
  beforeEach(() => {
    vi.mocked(revalidateReplica).mockClear();
    vi.mocked(invalidateDocumentMutation).mockClear();
  });

  it('re-reads the agent’s skills, its document tree and the changed skill’s detail', async () => {
    await syncReceiptSkillChanges([], [registryCreate]);

    expect(revalidateReplica).toHaveBeenCalledWith(agentOwnedSkillListResource, 'agt_1');
    expect(revalidateReplica).toHaveBeenCalledWith(agentOwnedSkillDetailResource, 'agt_1/skl_new');
    expect(invalidateDocumentMutation).toHaveBeenCalledWith({
      agentId: 'agt_1',
      cause: 'agent-document',
    });
  });

  it('does nothing when no new skill receipt arrived', async () => {
    await syncReceiptSkillChanges([registryCreate], [registryCreate]);

    expect(revalidateReplica).not.toHaveBeenCalled();
    expect(invalidateDocumentMutation).not.toHaveBeenCalled();
  });
});
