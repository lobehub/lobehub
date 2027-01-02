import type { ResolvedUserMemoryEntityMatch } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  fromMessageGlossaryRef,
  GLOSSARY_REF_STALE_MS,
  isGlossaryRefStale,
  isSameGlossaryRefSnapshot,
  toMessageGlossaryRef,
} from './metadataSnapshot';
import {
  enqueueGlossaryLookup,
  invalidateGlossaryResolveCache,
  schedulePersistMessageGlossaryRef,
} from './useGlossaryResolve';

const mockResolveNames = vi.fn();
const mockUpdateMessageMetadata = vi.fn();

vi.mock('@/services/userMemory/entity', () => ({
  memoryEntityService: {
    resolveNames: (...args: unknown[]) => mockResolveNames(...args),
  },
}));

vi.mock('@/services/message', () => ({
  messageService: {
    updateMessageMetadata: (...args: unknown[]) => mockUpdateMessageMetadata(...args),
  },
}));

const sampleMatch: ResolvedUserMemoryEntityMatch = {
  entities: [
    {
      agentId: null,
      aiGenerated: false,
      createdAt: new Date('2027-01-01T00:00:00Z'),
      description: 'Isolated cloud sandbox runtime.',
      edgeCount: 2,
      glossary: {
        autoMatch: true,
        enabled: true,
        icon: null,
        shortDefinition: 'Cloud sandbox runtime compatible with E2B.',
        url: 'https://opensandbox.dev',
      },
      id: 'ent_os',
      isSelf: false,
      name: 'OpenSandbox',
      names: [
        {
          id: 'n1',
          kind: 'alias',
          name: 'Open Sandbox',
          normalized: 'open sandbox',
          sourceMemoryId: null,
        },
        {
          id: 'n2',
          kind: 'wrong',
          name: 'OpenSand',
          normalized: 'opensand',
          sourceMemoryId: null,
        },
      ],
      parentEntityId: null,
      projectId: null,
      relationship: null,
      role: null,
      state: 'active',
      type: 'product',
      updatedAt: new Date('2027-01-01T00:00:00Z'),
      userId: 'u1',
      userLocked: true,
      userMemoryId: 'mem_1',
      visibility: 'public',
      workspaceId: 'ws_1',
    },
  ],
  input: 'OpenSandbox',
  normalized: 'opensandbox',
  status: 'resolved',
};

describe('metadataSnapshot & message persistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockResolveNames.mockReset();
    mockUpdateMessageMetadata.mockReset();
    invalidateGlossaryResolveCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('round-trips resolved match through compact MessageGlossaryRef excluding wrong aliases', () => {
    const now = new Date('2027-01-02T10:00:00Z');
    const ref = toMessageGlossaryRef(sampleMatch, now);

    expect(ref.entities[0].aliases).toEqual(['Open Sandbox']);
    expect(isGlossaryRefStale(ref, now.getTime() + 1000)).toBe(false);
    expect(isGlossaryRefStale(ref, now.getTime() + GLOSSARY_REF_STALE_MS + 1000)).toBe(true);

    const restored = fromMessageGlossaryRef(ref);
    expect(restored.status).toBe('resolved');
    expect(restored.entities[0]).toMatchObject({
      id: 'ent_os',
      name: 'OpenSandbox',
      type: 'product',
      visibility: 'public',
    });
    expect(restored.entities[0].glossary?.shortDefinition).toBe(
      'Cloud sandbox runtime compatible with E2B.',
    );
  });

  it('detects meaningful snapshot changes including aiGenerated verification flips', () => {
    const ref = toMessageGlossaryRef(sampleMatch, new Date('2027-01-02T10:00:00Z'));

    expect(isSameGlossaryRefSnapshot(ref, sampleMatch)).toBe(true);
    expect(isSameGlossaryRefSnapshot(undefined, sampleMatch)).toBe(false);

    const unverifiedMatch: ResolvedUserMemoryEntityMatch = {
      ...sampleMatch,
      entities: [{ ...sampleMatch.entities[0], aiGenerated: true, userLocked: false }],
    };
    expect(isSameGlossaryRefSnapshot(ref, unverifiedMatch)).toBe(false);

    const editedDefMatch: ResolvedUserMemoryEntityMatch = {
      ...sampleMatch,
      entities: [
        {
          ...sampleMatch.entities[0],
          glossary: { ...sampleMatch.entities[0].glossary!, shortDefinition: 'Updated summary' },
        },
      ],
    };
    expect(isSameGlossaryRefSnapshot(ref, editedDefMatch)).toBe(false);
  });

  it('batches glossaryRefs metadata writes per message and deduplicates identical snapshots', async () => {
    mockUpdateMessageMetadata.mockResolvedValue({ success: true });

    schedulePersistMessageGlossaryRef('msg_1', sampleMatch);
    schedulePersistMessageGlossaryRef('msg_1', sampleMatch); // duplicate -> skipped
    schedulePersistMessageGlossaryRef('msg_1', {
      entities: [],
      input: 'R2 Brain',
      normalized: 'r2 brain',
      status: 'not_found',
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(mockUpdateMessageMetadata).toHaveBeenCalledTimes(1);
    const [msgId, payload] = mockUpdateMessageMetadata.mock.calls[0];
    expect(msgId).toBe('msg_1');
    expect(Object.keys(payload.glossaryRefs).sort()).toEqual(['opensandbox', 'r2 brain']);
  });

  it('batches concurrent lookups in the same scope into a single resolveNames request', async () => {
    mockResolveNames.mockResolvedValueOnce([
      { entities: [], input: 'OpenSandbox', normalized: 'opensandbox', status: 'not_found' },
      { entities: [], input: 'CRD', normalized: 'crd', status: 'not_found' },
    ]);

    enqueueGlossaryLookup('ws_1', 'OpenSandbox', false);
    enqueueGlossaryLookup('ws_1', 'opensandbox', false);
    enqueueGlossaryLookup('ws_1', 'CRD', false);

    await vi.advanceTimersByTimeAsync(20);

    expect(mockResolveNames).toHaveBeenCalledTimes(1);
    expect(mockResolveNames.mock.calls[0][0].names).toHaveLength(2);
  });

  it('keeps publicOnly and default buckets isolated', async () => {
    mockResolveNames.mockResolvedValue([]);

    enqueueGlossaryLookup('ws_1', 'OpenSandbox', false);
    enqueueGlossaryLookup('ws_1', 'OpenSandbox', true);

    await vi.advanceTimersByTimeAsync(20);

    expect(mockResolveNames).toHaveBeenCalledTimes(2);
    expect(mockResolveNames).toHaveBeenCalledWith({
      names: ['OpenSandbox'],
      publicOnly: undefined,
    });
    expect(mockResolveNames).toHaveBeenCalledWith({ names: ['OpenSandbox'], publicOnly: true });
  });
});
