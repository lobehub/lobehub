// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acceptanceEvidenceRuntime } from './acceptanceEvidence';

const mocks = vi.hoisted(() => ({
  documentFindByIds: vi.fn(),
  evidenceCreateMany: vi.fn(),
  evidenceListByRun: vi.fn(),
  fileDispute: vi.fn(),
  fileFindById: vi.fn(),
  operationFindById: vi.fn(),
  resultUpsert: vi.fn(),
  runFindByOperation: vi.fn(),
  runFindRound: vi.fn(),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { findById: mocks.operationFindById };
  }),
}));
vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn(function () {
    return { findByIds: mocks.documentFindByIds };
  }),
}));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { findById: mocks.fileFindById };
  }),
}));
vi.mock('@/database/models/verifyCheckResult', () => ({
  VerifyCheckResultModel: vi.fn(function () {
    return { upsertByCheckItem: mocks.resultUpsert };
  }),
}));
vi.mock('@/database/models/verifyEvidence', () => ({
  VerifyEvidenceModel: vi.fn(function () {
    return {
      createMany: mocks.evidenceCreateMany,
      listByRun: mocks.evidenceListByRun,
    };
  }),
}));
vi.mock('@/server/services/verify/dispute', () => ({ fileCheckDispute: mocks.fileDispute }));
vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return { findByOperation: mocks.runFindByOperation, findRoundForOperation: mocks.runFindRound };
  }),
}));

describe('acceptanceEvidenceRuntime', () => {
  const createRuntime = (operationId: string) =>
    acceptanceEvidenceRuntime.factory({
      operationId,
      serverDB: {} as never,
      toolManifestMap: {},
      userId: 'user-1',
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.operationFindById.mockResolvedValue({
      id: 'evidence-op',
      parentOperationId: 'parent-op',
    });
    mocks.runFindByOperation.mockImplementation(async (operationId) =>
      operationId === 'evidence-op'
        ? null
        : {
            id: 'run-1',
            plan: [
              {
                id: 'criterion-1',
                index: 0,
                required: true,
                title: 'Document',
                verifierType: 'llm',
              },
            ],
          },
    );
    // No topic round to inherit unless a test sets one up: own round only.
    mocks.runFindRound.mockImplementation(async (id) => mocks.runFindByOperation(id));
    mocks.resultUpsert.mockResolvedValue({ id: 'result-1' });
    mocks.evidenceCreateMany.mockResolvedValue([]);
    mocks.evidenceListByRun.mockResolvedValue([]);
  });

  it('records a documents.id reference as first-class evidence', async () => {
    mocks.documentFindByIds.mockResolvedValue([{ id: 'docs_123' }]);
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ documentId: 'docs_123', type: 'markdown' }],
    });

    expect(result.success).toBe(true);
    expect(mocks.evidenceCreateMany).toHaveBeenCalledWith([
      expect.objectContaining({ documentId: 'docs_123', fileId: null }),
    ]);
  });

  it('rejects an agent-document binding id instead of inserting it as a file', async () => {
    mocks.documentFindByIds.mockResolvedValue([]);
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ documentId: 'agent-document-binding-uuid', type: 'markdown' }],
    });

    expect(result).toEqual(expect.objectContaining({ error: 'UNKNOWN_DOCUMENT', success: false }));
    expect(mocks.resultUpsert).not.toHaveBeenCalled();
    expect(mocks.evidenceCreateMany).not.toHaveBeenCalled();
  });

  it('submits against its own run when the builder captures evidence inside the main Task', async () => {
    // A main Task run has no parentOperationId. Resolving only the parent made
    // every in-run submit fail NO_PARENT_OPERATION, which is why the Acceptance
    // could only ever be evidenced by the text-only post-run turn.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.fileFindById.mockResolvedValue({ id: 'files_shot' });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ fileId: 'files_shot', type: 'screenshot' }],
    });

    expect(result.success).toBe(true);
    expect(mocks.runFindByOperation).toHaveBeenCalledWith('task-op');
    expect(mocks.resultUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'task-op' }),
    );
  });

  it('submits repair evidence into the repair round instead of its failed parent', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'repair-op', parentOperationId: 'parent-op' });
    mocks.runFindByOperation.mockImplementation(async (id) => ({
      id: id === 'repair-op' ? 'repair-run' : 'parent-run',
      plan: [
        { id: 'criterion-1', index: 0, required: true, title: 'Document', verifierType: 'llm' },
      ],
    }));
    const runtime = createRuntime('repair-op');
    expect(
      (
        await runtime.submitEvidence({
          checkItemId: 'criterion-1',
          evidence: [{ content: 'corrected output', type: 'text' }],
        })
      ).success,
    ).toBe(true);
    expect(mocks.resultUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'repair-op', verifyRunId: 'repair-run' }),
    );
    expect(mocks.runFindByOperation).not.toHaveBeenCalledWith('parent-op');
  });

  it('keeps writing into the parent run from the post-run evidence turn', async () => {
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'raw output', type: 'text' }],
    });

    expect(result.success).toBe(true);
    expect(mocks.runFindByOperation).toHaveBeenCalledWith('parent-op');
  });

  it('lists the run criteria with the evidence already captured for each', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.runFindByOperation.mockResolvedValue({
      id: 'run-1',
      plan: [
        {
          id: 'criterion-1',
          index: 0,
          required: true,
          title: 'Document',
          verifierConfig: { requiredEvidence: [{ hint: 'full page', type: 'screenshot' }] },
          verifierType: 'llm',
        },
        { id: 'criterion-2', index: 1, required: false, title: 'Clean', verifierType: 'llm' },
      ],
    });
    mocks.evidenceListByRun.mockResolvedValue([
      { checkItemId: 'criterion-1' },
      { checkItemId: 'criterion-1' },
    ]);

    const runtime = createRuntime('task-op');

    const result = await runtime.listCriteria();

    expect(result).toEqual(
      expect.objectContaining({
        criteria: [
          {
            id: 'criterion-1',
            index: 0,
            required: true,
            requiredEvidence: [{ hint: 'full page', type: 'screenshot' }],
            submittedEvidence: 2,
            title: 'Document',
          },
          {
            id: 'criterion-2',
            index: 1,
            required: false,
            submittedEvidence: 0,
            title: 'Clean',
          },
        ],
        success: true,
      }),
    );
  });

  it('treats padded empty-string ids as absent instead of failing the lookup', async () => {
    // A live builder run submitted { content, documentId: '', fileId: '' } nine
    // times and every call was rejected as UNKNOWN_FILE, so the acceptance
    // ended with zero evidence. Empty strings are absent, not references.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'raw output', documentId: '', fileId: '', type: 'markdown' }],
    });

    expect(result.success).toBe(true);
    expect(mocks.fileFindById).not.toHaveBeenCalled();
    expect(mocks.documentFindByIds).not.toHaveBeenCalled();
    expect(mocks.evidenceCreateMany).toHaveBeenCalledWith([
      expect.objectContaining({ content: 'raw output', documentId: null, fileId: null }),
    ]);
  });

  it('returns readable content so the model does not see a synthetic tool failure', async () => {
    // A tool result with no readable `content` is replaced downstream by
    // `{"error":"Tool call failed"}`, which made a live builder abandon the
    // plan-driven path on its first call.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.listCriteria();

    expect(typeof result.content).toBe('string');
    expect(result.content).toContain('criterion-1');
    expect(result.content).toContain('Document');
  });

  it('accepts a caption alongside a cited artifact', async () => {
    // A live builder that had captured a screenshot AND wanted to describe it
    // was rejected, dropped the fileId, and resubmitted prose with the id
    // written into the text — the text-only outcome this path exists to prevent.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.fileFindById.mockResolvedValue({ id: 'files_shot' });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [
        { content: 'The sign-in page rendered', fileId: 'files_shot', type: 'screenshot' },
      ],
    });

    expect(result.success).toBe(true);
    expect(mocks.evidenceCreateMany).toHaveBeenCalledWith([
      expect.objectContaining({ content: 'The sign-in page rendered', fileId: 'files_shot' }),
    ]);
  });

  it('rejects an item that references both a document and a file', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ documentId: 'docs_1', fileId: 'files_1', type: 'markdown' }],
    });

    expect(result).toEqual(expect.objectContaining({ error: 'INVALID_EVIDENCE', success: false }));
  });

  it('waits for a plan that the fire-and-forget run-start instantiation has not landed yet', async () => {
    // Answering NO_ACCEPTANCE_PLAN to a builder that asks what to prove as its
    // first move reads as "this Task has no Acceptance", and the run then ends
    // with no evidence at all.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.runFindByOperation
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: 'run-1', plan: [] })
      .mockResolvedValue({
        id: 'run-1',
        plan: [{ id: 'criterion-1', index: 0, required: true, title: 'Late', verifierType: 'llm' }],
      });

    const runtime = createRuntime('task-op');

    const result = await runtime.listCriteria();

    expect(result.success).toBe(true);
    expect(result.criteria).toHaveLength(1);
    expect(mocks.runFindByOperation.mock.calls.length).toBeGreaterThan(2);
  });

  describe('a later run in the topic with no round of its own (T-730)', () => {
    // The verification session is bound to the operation that started it. A
    // builder resumed with feedback, an intervention or a retry runs as a new
    // operation, and every listCriteria answered NO_ACCEPTANCE_PLAN — so it had
    // no checkItemId and could never submit evidence.
    const topicRound = {
      id: 'first-run',
      operationId: 'first-op',
      plan: [{ id: 'criterion-1', index: 0, required: true, title: 'Doc', verifierType: 'llm' }],
    };

    beforeEach(() => {
      vi.useFakeTimers();
      mocks.operationFindById.mockImplementation(async (id) =>
        id === 'later-op'
          ? { id, parentOperationId: null }
          : { id, parentOperationId: null, taskId: 'task-1' },
      );
      mocks.runFindByOperation.mockResolvedValue(undefined);
      mocks.runFindRound.mockResolvedValue(topicRound);
    });
    afterEach(() => vi.useRealTimers());

    it('lists the criteria of the round it answers to once its own plan never lands', async () => {
      const pending = createRuntime('later-op').listCriteria();
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(result.success).toBe(true);
      expect(result.criteria).toEqual([expect.objectContaining({ id: 'criterion-1' })]);
      expect(mocks.runFindRound).toHaveBeenCalledWith('later-op');
    });

    it('does not hand a run whose own plan lands late its predecessor’s criteria', async () => {
      mocks.runFindByOperation.mockResolvedValueOnce(undefined).mockResolvedValue({
        id: 'own-run',
        plan: [{ id: 'own-1', index: 0, required: true, title: 'Own', verifierType: 'llm' }],
      });

      const pending = createRuntime('later-op').listCriteria();
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(result.criteria).toEqual([expect.objectContaining({ id: 'own-1' })]);
      expect(mocks.runFindRound).not.toHaveBeenCalled();
    });

    it('submits evidence into that round, addressed by its own operation', async () => {
      const result = await createRuntime('later-op').submitEvidence({
        checkItemId: 'criterion-1',
        evidence: [{ content: 'observed output', type: 'text' }],
      });

      expect(result.success).toBe(true);
      expect(mocks.resultUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'first-op', verifyRunId: 'first-run' }),
      );
    });

    it('files a dispute against that round', async () => {
      mocks.fileDispute.mockResolvedValue({ dispute: {}, message: 'Filed', success: true });

      await createRuntime('later-op').disputeCriterion({
        checkItemId: 'criterion-1',
        kind: 'invalid_criterion',
        reason: 'Out of scope',
      });

      expect(mocks.fileDispute).toHaveBeenCalledWith(
        {},
        'user-1',
        expect.objectContaining({ runOperationId: 'first-op', taskId: 'task-1' }),
        undefined,
      );
    });
  });

  it('rejects a visual type that has no artifact behind it', async () => {
    // A live builder submitted { type: 'screenshot', content: '…(see the
    // screenshot file)' } with no file, which would render on the acceptance
    // as a visual check with nothing to open.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'I opened the page and captured it', fileId: '', type: 'screenshot' }],
    });

    expect(result).toEqual(
      expect.objectContaining({ error: 'UNBACKED_VISUAL_EVIDENCE', success: false }),
    );
    expect(mocks.evidenceCreateMany).not.toHaveBeenCalled();
  });

  it('records the gif and transcript types a criterion can require', async () => {
    // The tool only offered markdown/screenshot/text/video, so a repair turn told
    // to supply a required gif or transcript could only send the wrong type and
    // fail the structural gate again, round after round.
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.fileFindById.mockResolvedValue({ id: 'files_gif' });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [
        { content: 'Rename applied in the list', fileId: 'files_gif', type: 'gif' },
        { content: '$ lh task view T-1\nstatus: done', type: 'transcript' },
      ],
    });

    expect(result.success).toBe(true);
    expect(mocks.evidenceCreateMany).toHaveBeenCalledWith([
      expect.objectContaining({ fileId: 'files_gif', type: 'gif' }),
      expect.objectContaining({ type: 'transcript' }),
    ]);
  });

  it('stores a GIF cited as a screenshot as a gif', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    mocks.fileFindById.mockResolvedValue({ fileType: 'image/gif', id: 'files_gif', name: 'a.gif' });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'Rename applied', fileId: 'files_gif', type: 'screenshot' }],
    });

    expect(result.success).toBe(true);
    expect(mocks.evidenceCreateMany).toHaveBeenCalledWith([
      expect.objectContaining({ fileId: 'files_gif', type: 'gif' }),
    ]);
  });

  it('rejects a gif with no artifact behind it', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'recorded a gif of the rename', type: 'gif' }],
    });

    expect(result).toEqual(
      expect.objectContaining({ error: 'UNBACKED_VISUAL_EVIDENCE', success: false }),
    );
  });

  it('rejects an unknown files.id before the evidence foreign key is evaluated', async () => {
    mocks.fileFindById.mockResolvedValue(undefined);
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ fileId: 'agent-document-binding-uuid', type: 'markdown' }],
    });

    expect(result).toEqual(expect.objectContaining({ error: 'UNKNOWN_FILE', success: false }));
    expect(mocks.evidenceCreateMany).not.toHaveBeenCalled();
  });

  it('echoes received fields when rejecting an empty evidence item', async () => {
    // T-574: a live builder resubmitted {type}-only items six times because the
    // rejection never showed what had arrived. The echo makes the gap visible.
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ type: 'text' }],
    });

    expect(result).toEqual(expect.objectContaining({ error: 'INVALID_EVIDENCE', success: false }));
    expect(result.content).toContain('The server received only [type] for the rejected item');
    expect(result.content).toContain('{"type":"text","content":"..."}');
    expect(mocks.evidenceCreateMany).not.toHaveBeenCalled();
  });

  // ROOT CAUSE:
  //
  // A builder cited a document without a `type`. Nothing checked the field, so
  // the insert hit the NOT NULL `verify_evidence.type` column and the tool call
  // failed as a server error the agent could not act on.
  //
  // Before: the item reached createMany with `type: undefined`.
  // After: it is rejected as INVALID_EVIDENCE with the received fields echoed.
  it.each([
    { label: 'missing', type: undefined },
    { label: 'blank', type: '  ' },
  ])('rejects an item whose type is $label instead of inserting it', async ({ type }) => {
    mocks.documentFindByIds.mockResolvedValue([{ id: 'docs_1' }]);
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ documentId: 'docs_1', type } as never],
    });

    expect(result).toEqual(expect.objectContaining({ error: 'INVALID_EVIDENCE', success: false }));
    expect(result.content).toContain('needs a `type`');
    expect(result.content).toContain('The server received only [documentId] for the rejected item');
    expect(mocks.evidenceCreateMany).not.toHaveBeenCalled();
  });

  it('echoes "no fields" when an item arrives with nothing recognizable', async () => {
    const runtime = createRuntime('evidence-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{}] as never,
    });

    expect(result).toEqual(expect.objectContaining({ error: 'INVALID_EVIDENCE', success: false }));
    expect(result.content).toContain('The server received only [no fields]');
  });

  it('echoes received fields when rejecting an unbacked visual item', async () => {
    mocks.operationFindById.mockResolvedValue({ id: 'task-op', parentOperationId: null });
    const runtime = createRuntime('task-op');

    const result = await runtime.submitEvidence({
      checkItemId: 'criterion-1',
      evidence: [{ content: 'I opened the page and captured it', type: 'screenshot' }],
    });

    expect(result).toEqual(
      expect.objectContaining({ error: 'UNBACKED_VISUAL_EVIDENCE', success: false }),
    );
    expect(result.content).toContain(
      'The server received only [content, type] for the rejected item',
    );
  });

  describe('disputeCriterion', () => {
    const runtime = () =>
      acceptanceEvidenceRuntime.factory({
        operationId: 'evidence-op',
        serverDB: {} as never,
        toolManifestMap: {},
        userId: 'user-1',
        workspaceId: 'ws-1',
      });

    it("files the dispute on the round that owns the plan, with the run's task", async () => {
      mocks.operationFindById.mockImplementation(async (id) =>
        id === 'evidence-op' ? { id, parentOperationId: 'parent-op' } : { id, taskId: 'task-1' },
      );
      mocks.fileDispute.mockResolvedValue({
        dispute: { kind: 'invalid_criterion' },
        message: 'Dispute upheld',
        success: true,
      });

      const result = await runtime().disputeCriterion({
        checkItemId: 'criterion-1',
        kind: 'invalid_criterion',
        reason: 'Out of scope',
      });

      expect(result).toMatchObject({ content: 'Dispute upheld', success: true });
      expect(mocks.fileDispute).toHaveBeenCalledWith(
        {},
        'user-1',
        expect.objectContaining({ runOperationId: 'parent-op', taskId: 'task-1' }),
        'ws-1',
      );
    });

    it('hands a refused dispute back as a readable answer', async () => {
      mocks.fileDispute.mockResolvedValue({
        error: 'ALREADY_RULED',
        message: 'A panel already overruled it.',
        success: false,
      });

      expect(
        await runtime().disputeCriterion({
          checkItemId: 'criterion-1',
          kind: 'invalid_criterion',
          reason: 'Again',
        }),
      ).toEqual({
        content: 'A panel already overruled it.',
        error: 'ALREADY_RULED',
        success: false,
      });
    });

    it('rejects an unknown kind before touching the round', async () => {
      const result = await runtime().disputeCriterion({
        checkItemId: 'criterion-1',
        kind: 'too_hard' as never,
        reason: 'It is hard',
      });

      expect(result).toMatchObject({ error: 'INVALID_ARGUMENTS', success: false });
      expect(mocks.fileDispute).not.toHaveBeenCalled();
    });
  });
});
