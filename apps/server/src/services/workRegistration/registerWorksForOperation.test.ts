import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import type * as WorkModule from '@/database/models/work';
import { WorkModel } from '@/database/models/work';
import { MarketService } from '@/server/services/market';

import { redeployFileWork, registerWorksForOperation } from './registerWorksForOperation';

const {
  mockFindById,
  mockFindFileById,
  mockListOperationTree,
  mockListPlugins,
  mockRegisterFile,
  mockRegisterShellArtboardResult,
  mockRegisterShellGithubResult,
  mockFindFileVersionByToolCall,
  mockExportAndUploadFile,
  mockCreateSandboxService,
  mockResolveSandboxSessionConfig,
  mockFillAgentWorkCost,
  mockUpdateMessage,
  mockFindMessageById,
} = vi.hoisted(() => ({
  mockCreateSandboxService: vi.fn(),
  mockResolveSandboxSessionConfig: vi.fn(),
  mockExportAndUploadFile: vi.fn(),
  mockFillAgentWorkCost: vi.fn(),
  mockFindById: vi.fn(),
  mockFindFileById: vi.fn(),
  mockFindFileVersionByToolCall: vi.fn(),
  mockFindMessageById: vi.fn(),
  mockListOperationTree: vi.fn(),
  mockListPlugins: vi.fn(),
  mockRegisterFile: vi.fn(),
  mockRegisterShellArtboardResult: vi.fn(),
  mockRegisterShellGithubResult: vi.fn(),
  mockUpdateMessage: vi.fn(),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return {
      findById: mockFindById,
      listOperationTree: mockListOperationTree,
    };
  }),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { findById: mockFindFileById };
  }),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return {
      findById: mockFindMessageById,
      listMessagePluginsForOperation: mockListPlugins,
      update: mockUpdateMessage,
    };
  }),
}));

vi.mock('@/database/models/work', async (importOriginal) => ({
  // The push scanner parses git's own report with the real parser.
  parseGitPushResult: (await importOriginal<typeof WorkModule>()).parseGitPushResult,
  WorkModel: vi.fn(function () {
    return {
      fillAgentWorkCost: mockFillAgentWorkCost,
      findFileVersionByToolCall: mockFindFileVersionByToolCall,
      registerFile: mockRegisterFile,
      registerShellArtboardResult: mockRegisterShellArtboardResult,
      registerShellGithubResult: mockRegisterShellGithubResult,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      getFileAccessUrl: async ({ id }: { id: string }) => `/f/${id}`,
    };
  }),
}));
vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/server/services/sandbox', () => ({
  createSandboxService: mockCreateSandboxService,
  resolveSandboxSessionConfig: mockResolveSandboxSessionConfig,
}));

const serverDB = {} as any;
const baseParams = { operationId: 'op-1', serverDB, userId: 'user-1', workspaceId: undefined };

const rootOp = {
  agentId: 'agent-1',
  completedAt: new Date('2026-07-20T00:05:00.000Z'),
  cost: { total: 0.5 },
  id: 'op-1',
  startedAt: new Date('2026-07-20T00:00:00.000Z'),
  threadId: 'thread-1',
  topicId: 'topic-1',
  totalCost: 0.5,
  usage: { tokens: 10 },
};

/** A sandbox writeFile plugin row for `path`. */
const writeRow = (id: string, path: string) => ({
  apiName: 'writeFile',
  arguments: JSON.stringify({ path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'lobe-cloud-sandbox',
  state: { path, success: true },
  toolCallId: `tc-${id}`,
});

/** A successful sandbox exportFile plugin row for `path` (code-generated artifact flow). */
const exportRow = (id: string, path: string) => ({
  apiName: 'exportFile',
  arguments: JSON.stringify({ path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'lobe-cloud-sandbox',
  state: { downloadUrl: `https://f/${id}`, filename: path.split('/').pop(), path },
  toolCallId: `tc-${id}`,
});

/** Last path segment — the export identity keys off the file, not the (mangled) upload name. */
const base = (path: string) => path.split('/').pop() ?? path;

/**
 * A successful skills-tool exportFile plugin row for `path` (skill-driven
 * artifact flow, e.g. the pptx skill). Its persisted state carries NO `path` —
 * only file identity fields — so the path must come from the call arguments.
 */
const skillsExportRow = (id: string, path: string) => ({
  apiName: 'exportFile',
  arguments: JSON.stringify({ filename: base(path), path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'builtin-skills',
  state: { fileId: `file-${id}`, filename: base(path), url: `https://f/${id}` },
  toolCallId: `tc-${id}`,
});

/** A codex `command_execution` plugin row whose command may run `gh`. */
const codexCommandRow = (id: string, command: string, output: string, exitCode = 0) => ({
  apiName: 'command_execution',
  arguments: JSON.stringify({ command }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'codex',
  state: { exitCode, output, stdout: output, success: exitCode === 0 },
  toolCallId: `tc-${id}`,
});

/** A claude-code `Bash` plugin row — stdout rides the message CONTENT, no state. */
const claudeCodeBashRow = (id: string, command: string, content: string) => ({
  apiName: 'Bash',
  arguments: JSON.stringify({ command }),
  content,
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'claude-code',
  toolCallId: `tc-${id}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockListOperationTree.mockResolvedValue([rootOp]);
  // Default: no parent lookup needed (root ops). Sub-op tests override this.
  mockFindById.mockResolvedValue(null);
  // No reusable exportFile record by default, so export-only files re-export.
  mockFindFileById.mockResolvedValue(undefined);
  // No pre-existing version by default, so every entity file exports + registers.
  mockFindFileVersionByToolCall.mockResolvedValue(null);
  mockRegisterShellGithubResult.mockResolvedValue({ id: 'work-github' });
  mockUpdateMessage.mockResolvedValue({ success: true });
  mockFindMessageById.mockResolvedValue(undefined);
  mockCreateSandboxService.mockReturnValue({ exportAndUploadFile: mockExportAndUploadFile });
  mockResolveSandboxSessionConfig.mockResolvedValue({
    claim: null,
    drive: 'personal',
    mode: 'ephemeral',
  });
  mockRegisterFile.mockImplementation(async (params: any) => ({
    currentVersionId: `ver-${params.filePath}`,
    id: `work-${params.filePath}`,
  }));
  // Key the exported identity off the source path's basename (not the upload
  // filename, which is now prefixed with the op id + a path hash for object-key
  // uniqueness) so the assertions below stay stable.
  mockExportAndUploadFile.mockImplementation(async (path: string) => {
    const filename = base(path);
    return {
      fileId: `file-${filename}`,
      filename,
      mimeType: 'application/vnd.openxmlformats',
      size: 2048,
      success: true,
      url: `s3://exports/${filename}`,
    };
  });
});

describe('registerWorksForOperation', () => {
  it('hands the loaded operation tree to the caller before the scan', async () => {
    mockListPlugins.mockResolvedValue([]);
    const onOperationTreeLoaded = vi.fn();

    await registerWorksForOperation(baseParams, { onOperationTreeLoaded });

    expect(onOperationTreeLoaded).toHaveBeenCalledWith([rootOp]);
  });

  it('fills the cost of agent-written Works even when the run left no plugin records', async () => {
    mockListPlugins.mockResolvedValue([]);

    await registerWorksForOperation(baseParams);

    expect(mockFillAgentWorkCost).toHaveBeenCalledWith(
      expect.objectContaining({ cumulativeCost: 0.5, rootOperationId: 'op-1' }),
    );
  });

  it('registers a share visitor run under the share scope with file provenance', async () => {
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);
    const agentShareVisitor = { shareId: 'share-1', visitorUserId: 'visitor-1' };

    await registerWorksForOperation({ ...baseParams, agentShareVisitor });

    // The scan must opt in to share-visitor rows: the visitor's tool messages
    // hang off a topic with a non-null `senderId`, which the default
    // `ownership()` predicate excludes (the scan would find nothing).
    expect(vi.mocked(MessageModel)).toHaveBeenCalledWith(serverDB, 'user-1', undefined, undefined, {
      includeShareVisitor: true,
    });
    // The registry is opened under the share scope of the completing op's
    // topic, so the Work row is stamped and hidden from the creator's lists.
    expect(vi.mocked(WorkModel)).toHaveBeenCalledWith(serverDB, 'user-1', undefined, {
      shareId: 'share-1',
      topicId: 'topic-1',
      type: 'agentShare',
      visitorUserId: 'visitor-1',
    });
    // The exported entity file carries the same provenance the visitor upload
    // path stamps, keeping it out of the creator's library.
    expect(mockExportAndUploadFile).toHaveBeenCalledWith(
      '/mnt/data/deck.pptx',
      'deck.pptx',
      expect.objectContaining({ metadata: { agentShare: agentShareVisitor } }),
    );
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
  });

  it('opens the ordinary registry and exports without provenance for a creator run', async () => {
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);

    await registerWorksForOperation(baseParams);

    expect(vi.mocked(WorkModel)).toHaveBeenCalledWith(serverDB, 'user-1', undefined, undefined);
    expect(vi.mocked(MessageModel)).toHaveBeenCalledWith(serverDB, 'user-1', undefined, undefined, {
      includeShareVisitor: false,
    });
    expect(mockExportAndUploadFile.mock.calls[0][2]).not.toHaveProperty('metadata');
  });

  it('exports from the sandbox session the run used for a workspace drive run', async () => {
    // A skills-driven docx export in a workspace topic: the run's tools reached
    // the workspace sandbox (acting account + drive claim on the token). The
    // completion export must open that same session, or it reads the personal
    // ephemeral sandbox, where the file does not exist, and no card appears.
    mockListPlugins.mockResolvedValue([
      {
        apiName: 'exportFile',
        arguments: JSON.stringify({ filename: 'contract.docx', path: '/tmp/lk/contract.docx' }),
        createdAt: new Date('2026-07-20T00:01:00.000Z'),
        id: 'a',
        identifier: 'builtin-skills',
        state: { fileId: 'file-x', filename: 'contract.docx', url: 'https://f/file-x' },
        toolCallId: 'tc-a',
      },
    ]);
    const claim = { key: 'ws-1', scope: 'workspace' };
    mockResolveSandboxSessionConfig.mockResolvedValue({
      claim,
      cwd: '/mnt/workspace/folder',
      drive: 'public',
      mode: 'drive',
      workingDir: '/mnt/workspace',
    });

    await registerWorksForOperation({ ...baseParams, workspaceId: 'ws-1' });

    expect(mockResolveSandboxSessionConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        isShareVisitorRun: false,
        topicId: 'topic-1',
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    );
    expect(vi.mocked(MarketService)).toHaveBeenCalledWith({
      userInfo: {
        sandboxOperation: { operationId: 'op-1', topicId: 'topic-1' },
        sandboxStorage: claim,
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
    });
    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxCwd: '/mnt/workspace/folder',
        sandboxMode: 'drive',
        sandboxWorkingDir: '/mnt/workspace',
        topicId: 'topic-1',
      }),
    );
    expect(mockExportAndUploadFile).toHaveBeenCalledWith(
      '/tmp/lk/contract.docx',
      'contract.docx',
      expect.anything(),
    );
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
  });

  it('registers one file Work version per edited entity file', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/deck.pptx'),
      writeRow('bb', '/mnt/data/sheet.xlsx'),
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(2);
    const deck = mockRegisterFile.mock.calls.find(
      (c) => c[0].filePath === '/mnt/data/deck.pptx',
    )![0];
    expect(deck).toMatchObject({
      agentId: 'agent-1',
      cumulativeCost: 0.5,
      filePath: '/mnt/data/deck.pptx',
      messageId: 'a',
      rootOperationId: 'op-1',
      threadId: 'thread-1',
      title: 'deck.pptx',
      // Stable dedup key → one version per operation (DB enforces idempotency).
      toolCallId: 'op:op-1',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'writeFile',
      topicId: 'topic-1',
      userId: 'user-1',
    });
    expect(deck.metadata).toMatchObject({
      fileId: 'file-deck.pptx',
      filePath: '/mnt/data/deck.pptx',
      fileSize: 2048,
      fileUrl: 's3://exports/deck.pptx',
      linesAdded: 0,
      linesDeleted: 0,
      mimeType: 'application/vnd.openxmlformats',
    });
    expect(deck.cumulativeUsage).toMatchObject({ cost: { total: 0.5 }, usage: { tokens: 10 } });
  });

  it('skips unexecuted human-intervention rows (pending / rejected approvals)', async () => {
    /** An approval-parked row: empty result, only `arguments` carries the path. */
    const parkedRow = (id: string, path: string, status: string) => ({
      apiName: 'writeFile',
      arguments: JSON.stringify({ path }),
      createdAt: new Date('2026-07-20T00:01:00.000Z'),
      id,
      identifier: 'lobe-cloud-sandbox',
      intervention: { status },
      state: undefined,
      toolCallId: `tc-${id}`,
    });
    mockListPlugins.mockResolvedValue([
      // Without the filter the scanner falls back from the missing `state.path`
      // to `arguments.path` and would export a file the user never approved.
      parkedRow('pending-1', '/mnt/data/parked.docx', 'pending'),
      parkedRow('rejected-1', '/mnt/data/refused.xlsx', 'rejected'),
      // Approved rows executed on resume and carry a real result state.
      { ...writeRow('a', '/mnt/data/deck.pptx'), intervention: { status: 'approved' } },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/mnt/data/deck.pptx');
  });

  it('collapses multiple edits of the same file into a single version', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/deck.pptx'),
      {
        apiName: 'editFile',
        arguments: JSON.stringify({ path: '/mnt/data/deck.pptx' }),
        createdAt: new Date('2026-07-20T00:02:00.000Z'),
        id: 'edit-2',
        identifier: 'lobe-cloud-sandbox',
        state: { linesAdded: 3, linesDeleted: 1, path: '/mnt/data/deck.pptx' },
        toolCallId: 'tc-edit-2',
      },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    const call = mockRegisterFile.mock.calls[0][0];
    // Provenance points at the LAST edit of the file.
    expect(call).toMatchObject({ messageId: 'edit-2', toolName: 'editFile' });
    expect(call.metadata).toMatchObject({ linesAdded: 3, linesDeleted: 1 });
  });

  it('skips a file whose sandbox export fails and continues with the rest', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/broken.pptx'),
      writeRow('bb', '/mnt/data/ok.xlsx'),
    ]);
    mockExportAndUploadFile.mockImplementation(async (path: string) => {
      const filename = base(path);
      if (filename === 'broken.pptx') {
        return {
          error: { code: 'EXPORT_FAILED', message: 'export boom for broken.pptx' },
          filename,
          success: false,
        };
      }
      return {
        fileId: `file-${filename}`,
        filename,
        mimeType: 'application/vnd.ms-excel',
        size: 1024,
        success: true,
        url: `s3://exports/${filename}`,
      };
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const outcome = await registerWorksForOperation(baseParams);

    // The production warning must not leak user file names (path or raw message).
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = warnSpy.mock.calls[0].map(String).join(' ');
    expect(logged).toContain('EXPORT_FAILED');
    expect(logged).not.toContain('broken.pptx');
    warnSpy.mockRestore();

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/mnt/data/ok.xlsx');
    // The outcome summary must report the failed export so the caller withholds
    // the `_fileWorksRegistered` marker and a later call retries it.
    expect(outcome).toEqual({ attempted: 2, failed: 1 });
  });

  it('reports a zero-failure outcome when every entity file registers', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/deck.pptx'),
      writeRow('bb', '/mnt/data/sheet.xlsx'),
    ]);

    const outcome = await registerWorksForOperation(baseParams);

    expect(outcome).toEqual({ attempted: 2, failed: 0 });
  });

  it('counts an idempotent probe skip as a success, not a failure', async () => {
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);
    // The (op, file) version already exists from a previous attempt.
    mockFindFileVersionByToolCall.mockResolvedValue({ id: 'ver-existing' });

    const outcome = await registerWorksForOperation(baseParams);

    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attempted: 1, failed: 0 });
  });

  it('ignores non-entity files (html / other extensions)', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/page.html'),
      writeRow('bb', '/mnt/data/notes.txt'),
      writeRow('ccc', '/mnt/data/report.docx'),
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/mnt/data/report.docx');
  });

  it('skips entity files whose last edit is NOT sandbox-backed (hetero provenance)', async () => {
    // A codex (device-side) edit has no counterpart inside the topic's cloud
    // sandbox — exporting it would fail or pick up a stale same-path file.
    mockListPlugins.mockResolvedValue([
      {
        apiName: 'file_change',
        arguments: undefined,
        createdAt: new Date('2026-07-20T00:01:00.000Z'),
        id: 'hetero-1',
        identifier: 'codex',
        state: {
          changes: [{ kind: 'update', linesAdded: 3, linesDeleted: 1, path: '/x/report.xlsx' }],
        },
        toolCallId: 'tc-hetero-1',
      },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
    expect(mockRegisterFile).not.toHaveBeenCalled();
  });

  it('registers sandbox-backed entities while skipping hetero-provenance ones in the same op', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/deck.pptx'),
      {
        apiName: 'file_change',
        arguments: undefined,
        createdAt: new Date('2026-07-20T00:02:00.000Z'),
        id: 'hetero-1',
        identifier: 'codex',
        state: {
          changes: [{ kind: 'update', linesAdded: 3, linesDeleted: 1, path: '/x/report.xlsx' }],
        },
        toolCallId: 'tc-hetero-1',
      },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/mnt/data/deck.pptx');
  });

  it('prefers the terminal state totals over the (not-yet-persisted) op row', async () => {
    // Pre-snapshot registration runs BEFORE recordCompletion writes the op row's
    // cost/usage columns — the row still reads null on a first completion.
    mockListOperationTree.mockResolvedValue([
      { ...rootOp, cost: null, totalCost: null, usage: null },
    ]);
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);

    await registerWorksForOperation({
      ...baseParams,
      finalCost: { total: 1.25 },
      finalUsage: { tokens: 42 },
    });

    const call = mockRegisterFile.mock.calls[0][0];
    expect(call.cumulativeCost).toBe(1.25);
    expect(call.cumulativeUsage).toMatchObject({ cost: { total: 1.25 }, usage: { tokens: 42 } });
  });

  it('rolls terminal child-op spend into the state-sourced cumulative cost', async () => {
    // Children complete before their root, so their rows already carry final
    // totals; the state-sourced figure must match the op row's rolled-up column.
    mockListOperationTree.mockResolvedValue([
      { ...rootOp, cost: null, totalCost: null, usage: null },
      { ...rootOp, id: 'child-1', parentOperationId: 'op-1', totalCost: 0.3 },
    ]);
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);

    await registerWorksForOperation({
      ...baseParams,
      finalCost: { total: 1 },
      finalUsage: { tokens: 42 },
    });

    expect(mockRegisterFile.mock.calls[0][0].cumulativeCost).toBe(1.3);
  });

  it('registers a code-generated entity artifact from its exportFile record', async () => {
    // python-pptx / reportlab artifacts are produced by executeCode (a scanner
    // blind spot) — the exportFile call is the only record carrying the path.
    mockListPlugins.mockResolvedValue([
      {
        apiName: 'executeCode',
        arguments: JSON.stringify({ code: 'make_deck()' }),
        createdAt: new Date('2026-07-20T00:01:00.000Z'),
        id: 'exec-1',
        identifier: 'lobe-cloud-sandbox',
        state: { success: true },
        toolCallId: 'tc-exec-1',
      },
      exportRow('bb', '/workspace/deck.pptx'),
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    // Re-exported through the collision-proof pipeline, not the exportFile blob.
    expect(mockExportAndUploadFile.mock.calls[0][0]).toBe('/workspace/deck.pptx');
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/workspace/deck.pptx',
      messageId: 'bb',
      title: 'deck.pptx',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'exportFile',
    });
  });

  it('registers a skill-generated entity artifact from its builtin-skills exportFile record', async () => {
    // A skill flow (e.g. the pptx skill) routes generation through the skills
    // tool: execScript builds the deck, and the skills exportFile — whose
    // state carries no `path` — is the only record with the artifact's location.
    mockListPlugins.mockResolvedValue([
      {
        apiName: 'execScript',
        arguments: JSON.stringify({ script: 'node make_deck.mjs' }),
        createdAt: new Date('2026-07-20T00:01:00.000Z'),
        id: 'exec-1',
        identifier: 'builtin-skills',
        state: { exitCode: 0, success: true },
        toolCallId: 'tc-exec-1',
      },
      skillsExportRow('bb', '/workspace/deck.pptx'),
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    // Re-exported from the topic sandbox through the collision-proof pipeline.
    expect(mockExportAndUploadFile.mock.calls[0][0]).toBe('/workspace/deck.pptx');
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/workspace/deck.pptx',
      messageId: 'bb',
      title: 'deck.pptx',
      toolIdentifier: 'builtin-skills',
      toolName: 'exportFile',
    });
  });

  it('ignores failed, stateless, and non-entity builtin-skills exportFile records', async () => {
    mockListPlugins.mockResolvedValue([
      skillsExportRow('a', '/workspace/notes.txt'),
      { ...skillsExportRow('bb', '/workspace/bad.pptx'), error: 'export boom' },
      // A failed skills export persists no state (success: false, content only).
      { ...skillsExportRow('ccc', '/workspace/failed.pptx'), state: undefined },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  it('ignores non-entity, failed, and resultless exportFile records', async () => {
    mockListPlugins.mockResolvedValue([
      exportRow('a', '/workspace/notes.txt'),
      { ...exportRow('bb', '/workspace/bad.pptx'), error: 'export boom' },
      { ...exportRow('ccc', '/workspace/pending.pptx'), state: undefined },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  describe('export-only files reuse the exportFile record', () => {
    const ownedFile = {
      fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      id: 'file-exported',
      name: 'report.docx',
      size: 4096,
      url: 'code-interpreter-exports/2026-07-20/topic-1/0b6f2d8e-1c3a-4f5b-9d7e-2a4c6e8f0b1d-report.docx',
    };

    it.each([
      [
        'lobe-cloud-sandbox',
        {
          ...exportRow('bb', '/workspace/report.docx'),
          state: { ...exportRow('bb', '/workspace/report.docx').state, fileId: 'file-exported' },
        },
      ],
      [
        'builtin-skills',
        {
          ...skillsExportRow('bb', '/workspace/report.docx'),
          state: {
            ...skillsExportRow('bb', '/workspace/report.docx').state,
            fileId: 'file-exported',
          },
        },
      ],
    ])('registers a %s export without uploading a second copy', async (_identifier, row) => {
      mockListPlugins.mockResolvedValue([row]);
      mockFindFileById.mockResolvedValue(ownedFile);

      await registerWorksForOperation(baseParams);

      // A second upload would leave a duplicate object and `files` row.
      expect(mockExportAndUploadFile).not.toHaveBeenCalled();
      expect(mockFindFileById).toHaveBeenCalledWith('file-exported');
      expect(mockRegisterFile).toHaveBeenCalledTimes(1);
      expect(mockRegisterFile.mock.calls[0][0].metadata).toMatchObject({
        fileId: 'file-exported',
        fileSize: 4096,
        fileUrl: '/f/file-exported',
        mimeType: ownedFile.fileType,
      });
    });

    it('re-exports when the recorded file id is not a file this account owns', async () => {
      mockListPlugins.mockResolvedValue([skillsExportRow('bb', '/workspace/report.docx')]);
      mockFindFileById.mockResolvedValue(undefined);

      await registerWorksForOperation(baseParams);

      expect(mockFindFileById).toHaveBeenCalledWith('file-bb');
      expect(mockExportAndUploadFile).toHaveBeenCalledTimes(1);
      expect(mockRegisterFile.mock.calls[0][0].metadata.fileId).toBe('file-report.docx');
    });

    it('re-exports a record stored under the legacy filename-only key', async () => {
      // A bare-filename object is overwritten by the next same-day export of
      // that name, so a Work version reusing it would silently change bytes.
      mockListPlugins.mockResolvedValue([skillsExportRow('bb', '/workspace/report.docx')]);
      mockFindFileById.mockResolvedValue({
        ...ownedFile,
        url: 'code-interpreter-exports/2026-07-20/topic-1/report.docx',
      });

      await registerWorksForOperation(baseParams);

      expect(mockExportAndUploadFile).toHaveBeenCalledTimes(1);
      expect(mockRegisterFile.mock.calls[0][0].metadata.fileId).toBe('file-report.docx');
    });

    it('re-exports a legacy filename-only key whose name starts with a UUID', async () => {
      const name = '0b6f2d8e-1c3a-4f5b-9d7e-2a4c6e8f0b1d-report.docx';
      mockListPlugins.mockResolvedValue([skillsExportRow('bb', `/workspace/${name}`)]);
      mockFindFileById.mockResolvedValue({
        ...ownedFile,
        name,
        url: `code-interpreter-exports/2026-07-20/topic-1/${name}`,
      });

      await registerWorksForOperation(baseParams);

      expect(mockExportAndUploadFile).toHaveBeenCalledTimes(1);
    });

    it.each(['topic-1', 'another'])(
      'only reuses visitor-funded exports from the run topic (%s)',
      async (topic) => {
        const row = exportRow('bb', '/workspace/report.docx');
        mockListPlugins.mockResolvedValue([
          { ...row, state: { ...row.state, fileId: ownedFile.id } },
        ]);
        const visitorFileOwner = { userId: 'visitor-1', workspaceId: 'ws' };
        mockFindFileById.mockResolvedValue({
          ...ownedFile,
          ...visitorFileOwner,
          url: `visitor-exports/${topic}/${base(ownedFile.url)}`,
        });
        const agentShareVisitor = {
          shareId: 'share-1',
          visitorScope: { provider: 'provider', workspaceId: 'ws' },
          visitorUserId: 'visitor-1',
        };
        await registerWorksForOperation({ ...baseParams, agentShareVisitor });
        expect(mockCreateSandboxService).toHaveBeenCalledWith(
          expect.objectContaining({ visitorFileOwner, userId: 'user-1' }),
        );
        expect(mockExportAndUploadFile).toHaveBeenCalledTimes(topic === 'topic-1' ? 0 : 1);
      },
    );

    it('re-exports with share provenance for a share visitor run', async () => {
      mockListPlugins.mockResolvedValue([skillsExportRow('bb', '/workspace/report.docx')]);
      mockFindFileById.mockResolvedValue(ownedFile);
      const agentShareVisitor = { shareId: 'share-1', visitorUserId: 'visitor-1' };

      await registerWorksForOperation({ ...baseParams, agentShareVisitor });

      expect(mockFindFileById).not.toHaveBeenCalled();
      expect(mockExportAndUploadFile).toHaveBeenCalledWith(
        '/workspace/report.docx',
        'report.docx',
        expect.objectContaining({ metadata: { agentShare: agentShareVisitor } }),
      );
    });

    it('still exports the current sandbox file for a path that was edited and exported', async () => {
      mockListPlugins.mockResolvedValue([
        writeRow('a', '/mnt/data/data.csv'),
        skillsExportRow('bb', '/mnt/data/data.csv'),
      ]);
      mockFindFileById.mockResolvedValue(ownedFile);

      await registerWorksForOperation(baseParams);

      expect(mockFindFileById).not.toHaveBeenCalled();
      expect(mockExportAndUploadFile).toHaveBeenCalledTimes(1);
    });
  });

  it('does not double-register a path that was both edited and exported', async () => {
    mockListPlugins.mockResolvedValue([
      writeRow('a', '/mnt/data/data.csv'),
      exportRow('bb', '/mnt/data/data.csv'),
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    // The edit-scan entry wins (richer provenance/line data).
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/mnt/data/data.csv',
      toolName: 'writeFile',
    });
  });

  it('does not register a deleted entity file', async () => {
    mockListPlugins.mockResolvedValue([
      {
        apiName: 'file_change',
        arguments: undefined,
        createdAt: new Date('2026-07-20T00:01:00.000Z'),
        id: 'del-1',
        identifier: 'codex',
        state: {
          changes: [{ kind: 'delete', linesAdded: 0, linesDeleted: 5, path: '/x/old.pptx' }],
        },
        toolCallId: 'tc-del-1',
      },
    ]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  it('no-ops when the root operation has no topic', async () => {
    mockListOperationTree.mockResolvedValue([{ ...rootOp, topicId: null }]);

    await registerWorksForOperation(baseParams);

    expect(mockListPlugins).not.toHaveBeenCalled();
    expect(mockRegisterFile).not.toHaveBeenCalled();
  });

  it('no-ops for a sub-operation whose parent is still active (root will scan the tree)', async () => {
    // A normal sub-op completes while its parent is still running; the parent
    // scans the whole tree on its own completion, so registering here duplicates.
    mockListOperationTree.mockResolvedValue([{ ...rootOp, parentOperationId: 'parent-1' }]);
    mockFindById.mockResolvedValue({ status: 'running' });

    await registerWorksForOperation(baseParams);

    expect(mockFindById).toHaveBeenCalledWith('parent-1');
    expect(mockListPlugins).not.toHaveBeenCalled();
    expect(mockRegisterFile).not.toHaveBeenCalled();
  });

  it('no-ops for a sub-operation whose parent is parked (waiting_for_async_tool)', async () => {
    // Parked (waiting_for_human / waiting_for_async_tool) is NON-terminal: the
    // parent will resume, complete, and scan the whole subtree — so still a no-op.
    mockListOperationTree.mockResolvedValue([{ ...rootOp, parentOperationId: 'parent-1' }]);
    mockFindById.mockResolvedValue({ status: 'waiting_for_async_tool' });

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).not.toHaveBeenCalled();
  });

  it('registers an auto-repair sub-op once its parent has already reached a terminal state', async () => {
    // A repair op is spawned AFTER the parent reached a terminal state and ran
    // its own tree scan; the parent will never re-scan, so the repair must
    // register its OWN edits (a legitimately new version).
    mockListOperationTree.mockResolvedValue([{ ...rootOp, parentOperationId: 'parent-1' }]);
    mockFindById.mockResolvedValue({ status: 'done' });
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/fix.xlsx')]);

    await registerWorksForOperation(baseParams);

    expect(mockFindById).toHaveBeenCalledWith('parent-1');
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/mnt/data/fix.xlsx',
      // Dedup key is this op's OWN id — the repair produces a new version.
      toolCallId: 'op:op-1',
    });
  });

  it("scans ONLY the terminal-parent repair op's own records, never the tree", async () => {
    // The tree also holds a child of the completing op; a terminal-parent repair
    // path must scan only the completing op's records (tree scanning is reserved
    // for the root), so the child's edits are NOT swept in.
    mockListOperationTree.mockResolvedValue([
      { ...rootOp, parentOperationId: 'parent-1' },
      { ...rootOp, id: 'child-1', parentOperationId: 'op-1' },
    ]);
    mockFindById.mockResolvedValue({ status: 'error' });
    mockListPlugins.mockImplementation(async ({ operationId }: { operationId: string }) =>
      operationId === 'op-1'
        ? [writeRow('a', '/mnt/data/own.xlsx')]
        : [writeRow('bb', '/mnt/data/child.xlsx')],
    );

    await registerWorksForOperation(baseParams);

    // Only the completing op's plugin window is queried — the child is skipped.
    expect(mockListPlugins).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/mnt/data/own.xlsx');
  });

  it('uploads under a collision-proof storage name while keeping a clean display filename', async () => {
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);

    await registerWorksForOperation(baseParams);

    const [path, filename, options] = mockExportAndUploadFile.mock.calls[0];
    expect(path).toBe('/mnt/data/deck.pptx');
    // Display/download filename stays the clean basename...
    expect(filename).toBe('deck.pptx');
    // ...while the storage key is `${sha1(`${op}:${path}`).slice(0, 16)}-${basename}`.
    expect(options?.storageName).toMatch(/^[\da-f]{16}-deck\.pptx$/);
  });

  it('derives distinct storage names for two same-day operations editing the same path', async () => {
    // Real operationIds share an `op_${Date.now()}` prefix whose first 8 chars
    // only roll over every ~27.8h — hashing the FULL id (not a prefix) is what
    // keeps two same-day ops from clobbering each other's uploaded object.
    mockListOperationTree.mockImplementation(async (opId: string) => [{ ...rootOp, id: opId }]);
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/report.xlsx')]);

    await registerWorksForOperation({ ...baseParams, operationId: 'op_1784632944000_abc' });
    await registerWorksForOperation({ ...baseParams, operationId: 'op_1784632999000_def' });

    const first = mockExportAndUploadFile.mock.calls[0][2].storageName;
    const second = mockExportAndUploadFile.mock.calls[1][2].storageName;
    expect(first).not.toBe(second);
    // Both still end in the clean basename.
    expect(first).toMatch(/^[\da-f]{16}-report\.xlsx$/);
    expect(second).toMatch(/^[\da-f]{16}-report\.xlsx$/);
  });

  it('skips export + registration when the version was already registered (retry idempotency)', async () => {
    mockListPlugins.mockResolvedValue([writeRow('a', '/mnt/data/deck.pptx')]);
    mockFindFileVersionByToolCall.mockResolvedValue({ id: 'existing-version' });

    await registerWorksForOperation(baseParams);

    expect(mockFindFileVersionByToolCall).toHaveBeenCalledWith({
      filePath: '/mnt/data/deck.pptx',
      toolCallId: 'op:op-1',
      topicId: 'topic-1',
      userId: 'user-1',
    });
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
    expect(mockRegisterFile).not.toHaveBeenCalled();
  });

  it('gathers tool calls across the operation tree (root + sub-op)', async () => {
    const subOp = {
      ...rootOp,
      completedAt: new Date('2026-07-20T00:04:00.000Z'),
      id: 'sub-1',
      startedAt: new Date('2026-07-20T00:02:00.000Z'),
    };
    mockListOperationTree.mockResolvedValue([rootOp, subOp]);
    mockListPlugins.mockImplementation(async ({ operationId }: { operationId: string }) =>
      operationId === 'op-1'
        ? [writeRow('a', '/mnt/data/root.pptx')]
        : [writeRow('bb', '/mnt/data/sub.xlsx')],
    );

    await registerWorksForOperation(baseParams);

    expect(mockListPlugins).toHaveBeenCalledTimes(2);
    expect(mockRegisterFile).toHaveBeenCalledTimes(2);
    expect(mockRegisterFile.mock.calls.map((c) => c[0].filePath).sort()).toEqual([
      '/mnt/data/root.pptx',
      '/mnt/data/sub.xlsx',
    ]);
  });
});

describe('redeployFileWork', () => {
  it('is a resolved no-op integration seam', async () => {
    await expect(
      redeployFileWork({ filePath: '/x/a.pptx', versionId: 'v1', workId: 'w1' }),
    ).resolves.toBeUndefined();
  });
});

describe('registerWorksForOperation · shell artboard works', () => {
  it('hands a codex lh artboard create to the artboard scanner, not the github one', async () => {
    mockRegisterShellArtboardResult.mockResolvedValue({ id: 'work-artboard' });
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'a',
        `lh artboard create --title '首次进入'`,
        'artboard art_1 · revision 1 · 2 groups · 4 frames\n',
      ),
    ]);

    const outcome = await registerWorksForOperation({
      ...baseParams,
      assistantMessageId: 'msg-assistant',
    });

    expect(mockRegisterShellGithubResult).not.toHaveBeenCalled();
    expect(mockRegisterShellArtboardResult).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ command: `lh artboard create --title '首次进入'` }),
        rootOperationId: 'op-1',
        toolIdentifier: 'codex',
      }),
    );
    expect(outcome).toEqual({ anchorMessageId: 'msg-assistant', attempted: 1, failed: 0 });
  });
});

describe('registerWorksForOperation · shell github works', () => {
  it('registers a github Work from a codex gh pr create and stamps the anchor', async () => {
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'a',
        `git push && gh pr create --title 'Fix tray' --body 'Body'`,
        'https://github.com/lobehub/lobehub/pull/17654\n',
      ),
    ]);

    const outcome = await registerWorksForOperation({
      ...baseParams,
      assistantMessageId: 'msg-assistant',
    });

    expect(mockRegisterShellGithubResult).toHaveBeenCalledTimes(1);
    expect(mockRegisterShellGithubResult).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          command: `git push && gh pr create --title 'Fix tray' --body 'Body'`,
          exitCode: 0,
          output: 'https://github.com/lobehub/lobehub/pull/17654\n',
        }),
        messageId: 'a',
        rootOperationId: 'op-1',
        toolCallId: 'tc-a',
        toolIdentifier: 'codex',
        toolName: 'command_execution',
        topicId: 'topic-1',
      }),
      // Pull request linking: numbered `gh pr ready|merge` look up the topic's PRs.
      expect.objectContaining({ pullRequestLifecycle: true }),
    );
    // Hetero runs never pass callLlmFinalizer → the anchor is stamped here.
    expect(mockUpdateMessage).toHaveBeenCalledWith('msg-assistant', {
      metadata: { work: { rootOperationId: 'op-1' } },
    });
    expect(outcome).toEqual({ anchorMessageId: 'msg-assistant', attempted: 1, failed: 0 });
  });

  it('counts a failed anchor stamp so the completion backstop retries', async () => {
    // messageModel.update never throws — DB errors / no-matched-row come back
    // as { success: false }. A silent stamp failure would let the caller mark
    // the round complete while the Work stays invisible.
    mockUpdateMessage.mockResolvedValue({ success: false });
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'a',
        `gh pr create --title 'Fix tray'`,
        'https://github.com/lobehub/lobehub/pull/17654\n',
      ),
    ]);

    const outcome = await registerWorksForOperation({
      ...baseParams,
      assistantMessageId: 'msg-assistant',
    });

    expect(mockRegisterShellGithubResult).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ attempted: 1, failed: 1 });
  });

  it('reads claude-code Bash stdout from the message content', async () => {
    mockListPlugins.mockResolvedValue([
      claudeCodeBashRow(
        'b',
        `gh issue edit 952 --repo lobehub/lobehub --title 'Better'`,
        'https://github.com/lobehub/lobehub/issues/952',
      ),
    ]);

    await registerWorksForOperation({ ...baseParams, assistantMessageId: 'msg-assistant' });

    expect(mockRegisterShellGithubResult).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          exitCode: undefined,
          output: 'https://github.com/lobehub/lobehub/issues/952',
        }),
        toolIdentifier: 'claude-code',
        toolName: 'Bash',
      }),
      expect.objectContaining({ pullRequestLifecycle: true }),
    );
  });

  it('skips failed shell records and never stamps the anchor without a registration', async () => {
    mockRegisterShellGithubResult.mockResolvedValue(null);
    mockListPlugins.mockResolvedValue([
      // Non-zero exit: excluded before the normalizer is even consulted? No —
      // exitCode rides the data blob; exclusion here is the state error signal.
      { ...codexCommandRow('c', `gh pr create --title 'x'`, 'boom', 1), state: { error: 'boom' } },
      // Passes the cheap `gh ` pre-filter but is read-only → normalizes to null.
      claudeCodeBashRow('d', 'gh pr view 17654', 'https://github.com/lobehub/lobehub/pull/17654'),
      // No `gh ` in the command at all → dropped before the model is consulted.
      claudeCodeBashRow('e', 'ls -la', 'README.md'),
    ]);

    const outcome = await registerWorksForOperation({
      ...baseParams,
      assistantMessageId: 'msg-assistant',
    });

    // Row `c` is dropped by its state error; row `d` reaches the model but
    // normalizes to null (not a gh create/edit) — neither registers.
    expect(mockRegisterShellGithubResult).toHaveBeenCalledTimes(1);
    expect(mockUpdateMessage).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attempted: 0, failed: 0 });
  });

  it('counts a github registration failure so the completion marker is withheld', async () => {
    mockRegisterShellGithubResult.mockRejectedValue(new Error('db down'));
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'e',
        `gh pr create --title 'Fix'`,
        'https://github.com/lobehub/lobehub/pull/1',
      ),
    ]);

    const outcome = await registerWorksForOperation({
      ...baseParams,
      assistantMessageId: 'msg-assistant',
    });

    expect(outcome).toEqual({ attempted: 1, failed: 1 });
    expect(mockUpdateMessage).not.toHaveBeenCalled();
  });

  it('falls back to the tool message parent as anchor when no assistantMessageId', async () => {
    // Hetero single-step runs persist neither heteroCurrentMsgId nor
    // runningOperation.assistantMessageId, so heteroFinish passes no pointer.
    // The scan anchors on the assistant owning the registered gh tool call.
    mockFindMessageById.mockResolvedValue({ id: 'f', parentId: 'msg-owner-assistant' });
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'f',
        `gh pr create --title 'Fix'`,
        'https://github.com/lobehub/lobehub/pull/2',
      ),
    ]);

    const outcome = await registerWorksForOperation(baseParams);

    expect(mockFindMessageById).toHaveBeenCalledWith('f');
    expect(mockUpdateMessage).toHaveBeenCalledWith('msg-owner-assistant', {
      metadata: { work: { rootOperationId: 'op-1' } },
    });
    expect(outcome).toEqual({ anchorMessageId: 'msg-owner-assistant', attempted: 1, failed: 0 });
  });

  it('counts a missing anchor as failed so the completion marker is withheld', async () => {
    // No assistantMessageId and the fallback lookup resolves nothing → the
    // Work row exists but nothing would render it; the round must not be
    // marked complete.
    mockFindMessageById.mockResolvedValue(undefined);
    mockListPlugins.mockResolvedValue([
      codexCommandRow(
        'g',
        `gh pr create --title 'Fix'`,
        'https://github.com/lobehub/lobehub/pull/3',
      ),
    ]);

    const outcome = await registerWorksForOperation(baseParams);

    expect(mockUpdateMessage).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attempted: 1, failed: 1 });
  });
});
