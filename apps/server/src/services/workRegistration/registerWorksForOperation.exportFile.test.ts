import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as WorkModule from '@/database/models/work';

import { registerWorksForOperation } from './registerWorksForOperation';

const {
  mockCreateSandboxService,
  mockExportAndUploadFile,
  mockFillAgentWorkCost,
  mockFindById,
  mockFindFileById,
  mockFindFileVersionByToolCall,
  mockFindMessageById,
  mockListOperationTree,
  mockListPlugins,
  mockListSummariesByRootOperations,
  mockRegisterFile,
  mockRegisterShellArtboardResult,
  mockRegisterShellGithubResult,
  mockResolveSandboxSessionConfig,
  mockUpdateMessage,
} = vi.hoisted(() => ({
  mockCreateSandboxService: vi.fn(),
  mockExportAndUploadFile: vi.fn(),
  mockFillAgentWorkCost: vi.fn(),
  mockFindById: vi.fn(),
  mockFindFileById: vi.fn(),
  mockFindFileVersionByToolCall: vi.fn(),
  mockFindMessageById: vi.fn(),
  mockListOperationTree: vi.fn(),
  mockListPlugins: vi.fn(),
  mockListSummariesByRootOperations: vi.fn(),
  mockRegisterFile: vi.fn(),
  mockRegisterShellArtboardResult: vi.fn(),
  mockRegisterShellGithubResult: vi.fn(),
  mockResolveSandboxSessionConfig: vi.fn(),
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
  parseGitPushResult: (await importOriginal<typeof WorkModule>()).parseGitPushResult,
  WorkModel: vi.fn(function () {
    return {
      fillAgentWorkCost: mockFillAgentWorkCost,
      findFileVersionByToolCall: mockFindFileVersionByToolCall,
      listSummariesByRootOperations: mockListSummariesByRootOperations,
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

const base = (path: string) => path.split('/').pop() ?? path;

const writeRow = (id: string, path: string) => ({
  apiName: 'writeFile',
  arguments: JSON.stringify({ path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'lobe-cloud-sandbox',
  state: { path, success: true },
  toolCallId: `tc-${id}`,
});

const exportRow = (id: string, path: string) => ({
  apiName: 'exportFile',
  arguments: JSON.stringify({ path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'lobe-cloud-sandbox',
  state: { downloadUrl: `https://f/${id}`, filename: base(path), path },
  toolCallId: `tc-${id}`,
});

const skillsExportRow = (id: string, path: string) => ({
  apiName: 'exportFile',
  arguments: JSON.stringify({ filename: base(path), path }),
  createdAt: new Date(`2026-07-20T00:0${id.length}:00.000Z`),
  id,
  identifier: 'builtin-skills',
  state: { fileId: `file-${id}`, filename: base(path), url: `https://f/${id}` },
  toolCallId: `tc-${id}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockListOperationTree.mockResolvedValue([rootOp]);
  mockFindById.mockResolvedValue(null);
  mockFindFileById.mockResolvedValue(undefined);
  mockListSummariesByRootOperations.mockResolvedValue({});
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

describe('registerWorksForOperation · exportFile deliverables and dedup', () => {
  it('registers an explicitly exported .html file as a file Work and reuses its fileId', async () => {
    const ownedHtml = {
      fileType: 'text/html',
      id: 'file-html-1',
      name: 'report.html',
      size: 1024,
      url: 'code-interpreter-exports/2026-07-20/topic-1/0b6f2d8e-1c3a-4f5b-9d7e-2a4c6e8f0b1d-report.html',
    };
    mockListPlugins.mockResolvedValue([
      {
        ...exportRow('html-1', '/workspace/report.html'),
        state: {
          ...exportRow('html-1', '/workspace/report.html').state,
          fileId: 'file-html-1',
        },
      },
    ]);
    mockFindFileById.mockResolvedValue(ownedHtml);

    await registerWorksForOperation(baseParams);

    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/workspace/report.html',
      metadata: expect.objectContaining({
        fileId: 'file-html-1',
        fileSize: 1024,
        fileUrl: '/f/file-html-1',
        mimeType: 'text/html',
      }),
      title: 'report.html',
      toolName: 'exportFile',
    });
  });

  it('keeps an un-exported .html writeFile unregistered', async () => {
    mockListPlugins.mockResolvedValue([writeRow('html-w', '/workspace/draft.html')]);

    await registerWorksForOperation(baseParams);

    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  it('skips an exported file already covered by a collection Work (matching by fileId)', async () => {
    const row = exportRow('img-1', '/workspace/shot.png');
    mockListPlugins.mockResolvedValue([{ ...row, state: { ...row.state, fileId: 'file-shot-1' } }]);
    mockListSummariesByRootOperations.mockResolvedValue({
      'op-1': [
        {
          event: {
            metadata: {
              collection: {
                items: [{ fileId: 'file-shot-1', mimeType: 'image/png', url: 'https://f/1' }],
              },
            },
          },
          resourceType: 'collection',
          type: 'collection',
        },
      ],
    });

    await registerWorksForOperation(baseParams);
    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  it('skips an exported file covered by a link Work coveredPaths (exact and directory prefix)', async () => {
    mockListPlugins.mockResolvedValue([
      exportRow('e-exact', '/workspace/report.html'),
      exportRow('e-nested', '/workspace/site/assets/app.js'),
      exportRow('e-sibling', '/workspace/site-v2/index.html'),
    ]);
    mockListSummariesByRootOperations.mockResolvedValue({
      'op-1': [
        {
          event: { metadata: { coveredPaths: ['/workspace/./report.html', '/workspace/site/'] } },
          resourceType: 'link',
          type: 'external',
        },
      ],
    });

    await registerWorksForOperation(baseParams);
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0].filePath).toBe('/workspace/site-v2/index.html');
  });

  it('skips overwriting an agent-created file Work while keeping own op retry for the idempotent probe', async () => {
    mockListPlugins.mockResolvedValue([
      exportRow('e-agent', '/workspace/agent-created.html'),
      exportRow('e-own', '/workspace/own-retry.html'),
    ]);
    mockListSummariesByRootOperations.mockResolvedValue({
      'op-1': [
        {
          event: {
            metadata: { filePath: '/workspace/./agent-created.html' },
            toolCallId: 'cli-work-create-1',
          },
          type: 'file',
        },
        {
          event: {
            metadata: { filePath: '/workspace/own-retry.html' },
            toolCallId: 'op:op-1',
          },
          type: 'file',
        },
      ],
    });
    mockFindFileVersionByToolCall.mockImplementation(async ({ filePath }: { filePath: string }) =>
      filePath === '/workspace/own-retry.html' ? { id: 'ver-existing' } : null,
    );

    await registerWorksForOperation(baseParams);

    expect(mockFindFileVersionByToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/workspace/own-retry.html', toolCallId: 'op:op-1' }),
    );
    expect(mockFindFileVersionByToolCall).not.toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/workspace/agent-created.html' }),
    );
    expect(mockRegisterFile).not.toHaveBeenCalled();
    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
  });

  it('reuses a device-exported builtin-skills file record under files/<userId>/<uuid>/<name>', async () => {
    const deviceFile = {
      fileType: 'text/html',
      id: 'file-device-html',
      name: 'report.html',
      size: 2048,
      url: 'files/user-1/0b6f2d8e-1c3a-4f5b-9d7e-2a4c6e8f0b1d/report.html',
    };
    mockListPlugins.mockResolvedValue([
      {
        ...skillsExportRow('dev-1', '/workspace/report.html'),
        state: {
          ...skillsExportRow('dev-1', '/workspace/report.html').state,
          fileId: 'file-device-html',
        },
      },
    ]);
    mockFindFileById.mockResolvedValue(deviceFile);

    await registerWorksForOperation(baseParams);

    expect(mockExportAndUploadFile).not.toHaveBeenCalled();
    expect(mockRegisterFile).toHaveBeenCalledTimes(1);
    expect(mockRegisterFile.mock.calls[0][0]).toMatchObject({
      filePath: '/workspace/report.html',
      metadata: expect.objectContaining({
        fileId: 'file-device-html',
        fileSize: 2048,
        fileUrl: '/f/file-device-html',
        mimeType: 'text/html',
      }),
    });
  });
});
