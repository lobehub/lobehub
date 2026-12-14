import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ResumeModule from '../client-tool-resume.responses';
import { ResponsesService } from '../responses.service';

const {
  assertAgentMock,
  assertConversationMock,
  createStreamEventManagerMock,
  executeResponseRunMock,
  executeSyncMock,
  execAgentMock,
  findTopicMock,
  resumeParkedClientToolsMock,
} = vi.hoisted(() => ({
  assertAgentMock: vi.fn(),
  assertConversationMock: vi.fn(),
  createStreamEventManagerMock: vi.fn(),
  executeResponseRunMock: vi.fn(),
  executeSyncMock: vi.fn(),
  execAgentMock: vi.fn(),
  findTopicMock: vi.fn(),
  resumeParkedClientToolsMock: vi.fn(),
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: createStreamEventManagerMock,
}));
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: class {
    executeSync = executeSyncMock;
  },
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = execAgentMock;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = findTopicMock;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: assertAgentMock,
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: assertConversationMock,
}));
vi.mock('../client-tool-resume.responses', async (importOriginal) => {
  const actual = await importOriginal<typeof ResumeModule>();
  executeResponseRunMock.mockImplementation(actual.executeResponseRun);
  return {
    ...actual,
    executeResponseRun: executeResponseRunMock,
    resumeParkedClientTools: resumeParkedClientToolsMock,
  };
});
vi.mock('../../common/base.service', () => ({
  BaseService: class {
    db: any = null;
    userId = 'user_1';
    workspaceId = 'ws_1';
    constructor() {}
    log() {}
    resolveOperationPermission = vi.fn().mockResolvedValue({ isPermitted: true });
    createAuthorizationError(message: string) {
      return Object.assign(new Error(message), { name: 'AuthorizationError' });
    }
    createNotFoundError(message: string) {
      return Object.assign(new Error(message), { name: 'NotFoundError' });
    }
  },
}));

// Authorization happy path for every test here: these files exercise the run
// and streaming machinery, with `responses.authorization.test.ts` owning the
// denial matrix.
beforeEach(() => {
  assertAgentMock.mockResolvedValue(undefined);
  assertConversationMock.mockResolvedValue(undefined);
  findTopicMock.mockResolvedValue({ id: 'tpc_1' });
});

const buildService = () => new (ResponsesService as any)(null, 'user_1', { workspaceId: 'ws_1' });

const PNG_BASE64 = Buffer.from('fake png bytes').toString('base64');

describe('ResponsesService input images', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execAgentMock.mockResolvedValue({ operationId: 'op_1', success: true, topicId: 'tpc_1' });
    executeSyncMock.mockResolvedValue({ messages: [], status: 'done', stepCount: 1 });
  });

  it('attaches input_image parts of the user message to the run', async () => {
    await buildService().createResponse({
      input: [
        {
          content: [
            { text: 'What is in these pictures?', type: 'input_text' },
            { image_url: `data:image/png;base64,${PNG_BASE64}`, type: 'input_image' },
            { image_url: 'https://example.com/photo.jpg', type: 'input_image' },
          ],
          role: 'user',
          type: 'message',
        },
      ],
      model: 'agt_1',
    });

    const params = execAgentMock.mock.calls[0][0];
    expect(params.prompt).toBe('What is in these pictures?');
    expect(params.files).toHaveLength(2);
    expect(params.files[0]).toMatchObject({ mimeType: 'image/png', name: 'image-1.png' });
    expect(params.files[0].buffer.toString()).toBe('fake png bytes');
    expect(params.files[1]).toEqual({ name: 'image-2', url: 'https://example.com/photo.jpg' });
  });

  it('sends no files when the user message has no images', async () => {
    await buildService().createResponse({ input: 'hello', model: 'agt_1' });

    expect(execAgentMock.mock.calls[0][0].files).toBeUndefined();
  });

  it('ignores image urls that are neither data urls nor http(s)', async () => {
    await buildService().createResponse({
      input: [
        {
          content: [
            { text: 'look', type: 'input_text' },
            { image_url: 'file:///etc/passwd', type: 'input_image' },
            { type: 'input_image' },
          ],
          role: 'user',
          type: 'message',
        },
      ],
      model: 'agt_1',
    });

    expect(execAgentMock.mock.calls[0][0].files).toBeUndefined();
  });
});
