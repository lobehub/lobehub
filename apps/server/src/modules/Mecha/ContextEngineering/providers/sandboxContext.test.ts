// @vitest-environment node
import type { SandboxContextSnapshot } from '@lobechat/agent-runtime';
import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import { gatherContextFacts } from '@lobechat/mecha';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applySandboxFact,
  chooseSandboxContextBase,
  createSandboxContextResolver,
  formatSandboxChanges,
  sandboxChangesByMessage,
} from './sandboxContext';

const { redisGet, redisSet } = vi.hoisted(() => ({ redisGet: vi.fn(), redisSet: vi.fn() }));

vi.mock('@/server/services/redis', () => ({
  redisService: { sandboxContext: { get: redisGet, set: redisSet } },
}));

const TTL = 5 * 60 * 1000;
const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
const now = new Date(at(30));
const drive = { cwd: 'projects/site', mode: 'drive' as const };
const report = { name: 'report.csv', size: 10 };

const snapshot = (overrides: Partial<SandboxContextSnapshot> = {}): SandboxContextSnapshot => ({
  placement: { notes: [], value: drive },
  takenAt: at(0),
  uploadedFiles: { notes: [], value: [] },
  ...overrides,
});

describe('chooseSandboxContextBase', () => {
  const turn2 = [
    { createdAt: at(0), id: 'u1', role: 'user' },
    { createdAt: at(1), id: 'a1', role: 'assistant' },
    { createdAt: at(3), id: 'u2', role: 'user' },
  ];

  it('reuses the snapshot the run pinned', () => {
    const pinned = snapshot();
    expect(chooseSandboxContextBase({ cacheTtlMs: TTL, messages: turn2, now, pinned })).toEqual({
      pin: false,
      snapshot: pinned,
    });
  });

  it('continues the stored snapshot on a warm turn, noting on its user message', () => {
    const stored = snapshot();
    expect(chooseSandboxContextBase({ cacheTtlMs: TTL, messages: turn2, now, stored })).toEqual({
      continuingOn: 'u2',
      pin: true,
      snapshot: stored,
    });
  });

  it('takes a fresh snapshot after a cold gap', () => {
    const cold = [...turn2.slice(0, 2), { createdAt: at(20), id: 'u2', role: 'user' }];
    expect(
      chooseSandboxContextBase({ cacheTtlMs: TTL, messages: cold, now, stored: snapshot() }),
    ).toEqual({ pin: true, snapshot: { takenAt: now.toISOString() } });
  });

  it('takes a fresh snapshot when the stored one has a malformed fact', () => {
    const stored = { placement: { value: drive }, takenAt: at(0) };
    expect(chooseSandboxContextBase({ cacheTtlMs: TTL, messages: turn2, now, stored })).toEqual({
      pin: true,
      snapshot: { takenAt: now.toISOString() },
    });
  });

  it('takes a fresh snapshot after a history compression, even mid-run', () => {
    const compressed = [...turn2, { id: 'c1', role: 'compressedGroup' }];
    expect(
      chooseSandboxContextBase({ cacheTtlMs: TTL, messages: compressed, now, pinned: snapshot() }),
    ).toEqual({ pin: true, snapshot: { compressionId: 'c1', takenAt: now.toISOString() } });
  });
});

describe('applySandboxFact', () => {
  const visibleIds = new Set(['u1', 'u2']);

  it('adds a fact the snapshot has not seen, rendering it live', () => {
    const applied = applySandboxFact({ takenAt: at(0) }, 'placement', drive, { visibleIds });
    expect(applied.rendered).toEqual(drive);
    expect(applied.snapshot.placement).toEqual({ notes: [], value: drive });
    expect(applied.tail).toBeUndefined();
  });

  it('keeps the snapshot value and sends the change to the tail mid-run', () => {
    const start = snapshot();
    const applied = applySandboxFact(start, 'placement', null, { visibleIds });
    expect(applied.rendered).toEqual(drive);
    expect(applied.snapshot).toBe(start);
    expect(applied.tail).toEqual({ value: null });
  });

  it('notes the change on the continuing turn instead of the tail', () => {
    const applied = applySandboxFact(snapshot(), 'placement', null, {
      continuingOn: 'u2',
      visibleIds,
    });
    expect(applied.rendered).toEqual(drive);
    expect(applied.snapshot.placement?.notes).toEqual([{ messageId: 'u2', value: null }]);
    expect(applied.tail).toBeUndefined();
  });

  it('does not repeat a change an earlier visible note already states', () => {
    const start = snapshot({
      placement: { notes: [{ messageId: 'u1', value: null }], value: drive },
    });
    const applied = applySandboxFact(start, 'placement', null, { continuingOn: 'u2', visibleIds });
    expect(applied.snapshot).toBe(start);
    expect(applied.tail).toBeUndefined();
  });

  it('ignores a reordered file list', () => {
    const other = { name: 'a.txt' };
    const start = snapshot({ uploadedFiles: { notes: [], value: [report, other] } });
    const applied = applySandboxFact(start, 'uploadedFiles', [other, report], { visibleIds });
    expect(applied.tail).toBeUndefined();
  });

  it('ignores a reordered file list with repeated names', () => {
    const small = { name: 'image.png', size: 1 };
    const large = { name: 'image.png', size: 2 };
    const start = snapshot({ uploadedFiles: { notes: [], value: [small, large] } });
    const applied = applySandboxFact(start, 'uploadedFiles', [large, small], { visibleIds });
    expect(applied.tail).toBeUndefined();
  });
});

describe('sandboxChangesByMessage', () => {
  it('renders both facts noted on one message into one note', () => {
    const notes = sandboxChangesByMessage(
      snapshot({
        placement: { notes: [{ messageId: 'u2', value: null }], value: drive },
        uploadedFiles: { notes: [{ messageId: 'u2', value: [report] }], value: [] },
      }),
    );
    expect(Object.keys(notes!)).toEqual(['u2']);
    expect(notes!.u2).toContain('Files created here are temporary');
    expect(notes!.u2).toContain('/mnt/data/report.csv');
  });

  it('says when every uploaded file is gone', () => {
    expect(formatSandboxChanges({ uploadedFiles: { value: [] } })).toContain(
      'No user-uploaded files',
    );
  });
});

describe('createSandboxContextResolver', () => {
  const request = {
    agent: {},
    enabledToolIds: [CloudSandboxIdentifier],
    messages: [],
    topicId: 't1',
  };
  const messages = [{ createdAt: at(0), id: 'u1', role: 'user' }];

  beforeEach(() => {
    vi.clearAllMocks();
    redisGet.mockResolvedValue(undefined);
    redisSet.mockResolvedValue(undefined);
  });

  type SandboxFact = 'listSandboxFiles' | 'resolveSandboxPersistence';

  const step = async ({
    files,
    foundFirst,
    messages: turnMessages = messages,
    pinned,
    placement,
  }: {
    files: { name: string; size?: number; url?: string }[];
    /** The fact whose lookup ends before the other one starts. */
    foundFirst?: SandboxFact;
    messages?: typeof messages;
    pinned?: SandboxContextSnapshot;
    placement: typeof drive | undefined;
  }) => {
    const bindSandboxContext = vi.fn();
    const resolver = createSandboxContextResolver({
      agentId: 'agent-1',
      ctx: { bindSandboxContext } as never,
      now,
      state: { binding: pinned && { sandboxContext: pinned }, origin: { topicId: 't1' } } as never,
      turn: { cacheTtlMs: TTL, messages: turnMessages },
    });
    const providers = resolver.wrap({
      listSandboxFiles: async () => files,
      resolveSandboxPersistence: async () => placement,
    });
    if (foundFirst) {
      const foundLast =
        foundFirst === 'listSandboxFiles' ? 'resolveSandboxPersistence' : 'listSandboxFiles';
      const read = { ...providers } as Record<SandboxFact, (id: string) => Promise<any>>;
      const first = read[foundFirst]('t1');
      providers[foundFirst] = () => first;
      providers[foundLast] = () => first.then(() => read[foundLast]('t1'));
    }
    const facts = await gatherContextFacts(request as never, providers);
    return { bindSandboxContext, facts, outcome: await resolver.finish() };
  };

  it('pins and stores the snapshot on the first step', async () => {
    const { bindSandboxContext } = await step({ files: [], placement: drive });
    const pinned = bindSandboxContext.mock.calls[0][0];
    expect(pinned.placement).toEqual({ notes: [], value: drive });
    expect(redisSet).toHaveBeenCalledWith({ agentId: 'agent-1', topicId: 't1' }, pinned);
  });

  it('keeps the system-prompt variables when the folder is cleared and a file uploaded mid-run', async () => {
    const first = await step({ files: [], placement: drive });
    const pinned = first.bindSandboxContext.mock.calls[0][0];

    const second = await step({ files: [report], pinned, placement: undefined });
    expect(second.facts.variables.sandbox_workspace).toBe(first.facts.variables.sandbox_workspace);
    expect(second.facts.variables.sandbox_uploaded_files).toBe('');
    expect(second.bindSandboxContext).not.toHaveBeenCalled();
    expect(redisGet).toHaveBeenCalledTimes(1);
    expect(second.outcome.tail?.wrapper.tag).toBe('sandbox_changes');
    expect(second.outcome.tail?.content).toEqual({
      text: formatSandboxChanges({
        placement: { value: null },
        uploadedFiles: { value: [report] },
      }),
      type: 'text',
    });
  });

  it('keeps only the rendered file fields, so a re-signed url is not a change', async () => {
    const first = await step({
      files: [{ ...report, url: 'https://s3/report.csv?sig=1' }],
      placement: drive,
    });
    const pinned = first.bindSandboxContext.mock.calls[0][0];
    expect(pinned.uploadedFiles).toEqual({ notes: [], value: [report] });

    const second = await step({
      files: [{ ...report, url: 'https://s3/report.csv?sig=2' }],
      pinned,
      placement: drive,
    });
    expect(second.outcome.tail).toBeUndefined();
  });

  it('tells the model the same, whichever fact is found first', async () => {
    const told = async (foundFirst: SandboxFact) => {
      // The first turn, the next one with both facts changed, and a change while it runs.
      const start = await step({ files: [], foundFirst, placement: drive });
      const stored = start.bindSandboxContext.mock.calls[0][0];
      redisGet.mockResolvedValue(stored);
      const conversation = [
        { createdAt: at(0), id: 'u1', role: 'user' },
        { createdAt: at(1), id: 'a1', role: 'assistant' },
        { createdAt: at(3), id: 'u2', role: 'user' },
      ];
      const next = await step({
        files: [report],
        foundFirst,
        messages: conversation,
        placement: undefined,
      });
      const pinned = next.bindSandboxContext.mock.calls[0][0];
      const later = await step({
        files: [],
        foundFirst,
        messages: conversation,
        pinned,
        placement: drive,
      });
      redisGet.mockResolvedValue(undefined);
      return {
        order: Object.keys(stored).filter((key) => key !== 'takenAt'),
        shown: [start, next, later].map(({ facts, outcome }) => [facts.variables, outcome]),
      };
    };
    const [files, placement] = [
      await told('listSandboxFiles'),
      await told('resolveSandboxPersistence'),
    ];

    // The snapshot keeps the order they were found in.
    expect(files.order).toEqual(['uploadedFiles', 'placement']);
    expect(placement.order).toEqual(['placement', 'uploadedFiles']);
    // The request does not show it.
    expect(files.shown[1][1]).toHaveProperty('changesByMessage.u2');
    expect(files.shown[2][1]).toHaveProperty('tail');
    expect(JSON.stringify(files.shown)).toBe(JSON.stringify(placement.shown));
  });

  it('pins a stored snapshot continued unchanged without writing it back', async () => {
    const stored = snapshot();
    redisGet.mockResolvedValue(stored);
    const warmTurn = [
      { createdAt: at(0), id: 'u1', role: 'user' },
      { createdAt: at(1), id: 'a1', role: 'assistant' },
      { createdAt: at(3), id: 'u2', role: 'user' },
    ];

    const { bindSandboxContext, outcome } = await step({
      files: [],
      messages: warmTurn,
      placement: drive,
    });

    expect(bindSandboxContext).toHaveBeenCalledWith(stored);
    expect(redisSet).not.toHaveBeenCalled();
    expect(outcome).toEqual({});
  });

  it('reads and writes nothing when the step never asks for a sandbox fact', async () => {
    const resolver = createSandboxContextResolver({
      agentId: 'agent-1',
      ctx: {} as never,
      state: { origin: { topicId: 't1' } } as never,
      turn: { cacheTtlMs: TTL, messages },
    });
    expect(await resolver.finish()).toEqual({});
    expect(redisGet).not.toHaveBeenCalled();
  });
});
