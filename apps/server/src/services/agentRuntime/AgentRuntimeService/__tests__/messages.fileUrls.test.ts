/**
 * @vitest-environment node
 */
import type { AgentState } from '@lobechat/agent-runtime';
import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import { filesPrompts } from '@lobechat/prompts';
import type { UIChatMessage } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { serverMessagesEngine } from '@/server/modules/Mecha/ContextEngineering';
import { FileService } from '@/server/services/file';

import {
  type MessagesDeps,
  queryMessagesFromDB,
  queryStepEntryMessages,
  queryUiMessages,
  refreshMessagesFromDB,
} from '../messages';

// Storage signs a new URL each time it is asked (`X-Amz-Date` / `X-Amz-Signature`
// move with the clock); the file proxy URL depends only on the file id.
const { signCount } = vi.hoisted(() => ({ signCount: { value: 0 } }));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      createCachedPreSignedUrlForPreview: vi.fn(
        async (path: string) => `https://signed.test/${path}`,
      ),
      getFileAccessUrl: vi.fn(async (file: { id?: string | null }) => {
        return `https://app.example.com/f/${file.id}`;
      }),
      getFullFileUrl: vi.fn(async (path: string | null) => {
        signCount.value += 1;
        return `https://storage.example.com/${path}?X-Amz-Signature=${signCount.value}`;
      }),
    };
  }),
}));

vi.mock('@/server/services/workRegistration', () => ({
  resolveRunWorkAccessScope: vi.fn(),
}));

const rawImage = { alt: 'chart.png', id: 'file-image', url: 'files/u1/chart.png' };
const rawFile = {
  content: 'quarterly report',
  fileType: 'application/pdf',
  id: 'file-doc',
  name: 'report.pdf',
  size: 16,
  url: 'files/u1/report.pdf',
};

const userMessage = (): UIChatMessage =>
  ({
    content: 'compare these',
    createdAt: 0,
    fileList: [{ ...rawFile }],
    id: 'msg-user',
    imageList: [{ ...rawImage }],
    role: 'user',
    updatedAt: 0,
  }) as UIChatMessage;

const createState = (): AgentState =>
  ({ messages: [], origin: { agentId: 'agent-1', topicId: 'topic-1' } }) as unknown as AgentState;

const renderFilesInfo = (messages: UIChatMessage[]) => {
  const message = messages.find((item) => item.id === 'msg-user')!;
  return filesPrompts({
    fileList: message.fileList,
    imageList: message.imageList,
    messageId: message.id,
  });
};

interface QueryOptions {
  postProcessUrl: (
    path: string | null,
    file: { fileType: string; id?: string | null },
  ) => Promise<string>;
}

describe('agent runtime message reads keep <files_info> byte-stable across steps', () => {
  beforeEach(() => {
    signCount.value = 0;
  });

  it('keeps only text and this operation’s Channel exchange on isolated reloads', async () => {
    const post = {
      apiName: ChannelApiName.postMessage,
      arguments: '{}',
      id: 'call',
      identifier: ChannelIdentifier,
      type: 'builtin',
    };
    const exchange = (operationId: string, parentId: string, content: string) => [
      {
        content: '',
        createdAt: 1,
        id: operationId,
        metadata: { operationId },
        parentId,
        role: 'assistant',
        tools: [post],
        updatedAt: 1,
      },
      {
        content,
        createdAt: 2,
        id: `${operationId}-result`,
        parentId: operationId,
        plugin: post,
        pluginState: { private: 'owner-only' },
        role: 'tool',
        tool_call_id: post.id,
        updatedAt: 2,
      },
    ];
    const rows = [
      { ...userMessage(), metadata: { private: 'owner-only' } },
      ...exchange('old', 'msg-user', 'old result'),
      {
        content: 'previous answer',
        createdAt: 3,
        id: 'answer',
        parentId: 'old-result',
        role: 'assistant',
        updatedAt: 3,
      },
      {
        content: 'send',
        createdAt: 4,
        id: 'prompt',
        parentId: 'answer',
        role: 'user',
        updatedAt: 4,
      },
      ...exchange('current', 'prompt', 'message sent'),
    ];
    const query = vi.fn().mockResolvedValue(rows);
    const deps = {
      messageModel: { query },
      messageService: { prepareUiMessages: vi.fn(async () => rows), queryMessages: query },
      queryMessagesFromDB: (state: AgentState) => queryMessagesFromDB(deps, state),
    } as unknown as MessagesDeps;
    const state = createState();
    state.operationId = 'current';
    state.principal = { actor: { isolatedVisitorUserId: 'visitor' } };
    vi.mocked(FileService).mockClear();

    const entry = await queryStepEntryMessages(deps, state);
    const refreshed = await refreshMessagesFromDB(deps, state);
    const terminal = await queryUiMessages(deps, state);
    const { messages: modelInput } = await serverMessagesEngine({
      messages: state.messages,
      model: 'gpt-4',
      provider: 'openai',
    });
    expect(modelInput.filter(({ role }) => role === 'tool')).toEqual([
      expect.objectContaining({ content: 'message sent', tool_call_id: 'call' }),
    ]);
    for (const messages of [modelInput, refreshed, entry.uiMessages, terminal]) {
      const serialized = JSON.stringify(messages);
      expect(serialized).toContain('compare these');
      expect(serialized).toContain('previous answer');
      expect(serialized).toContain('message sent');
      expect(serialized).toContain(ChannelApiName.postMessage);
      expect(serialized).not.toMatch(/old result|owner-only|chart.png|quarterly report/);
    }
    expect(FileService).not.toHaveBeenCalled();
    expect(deps.messageService.prepareUiMessages).not.toHaveBeenCalled();
    expect(query.mock.calls.every(([, options]) => !options.postProcessUrl)).toBe(true);
  });

  it('scopes the step and resume queries to visitor attachments and signs them for the model', async () => {
    const query = vi.fn(async () => [userMessage()]);
    const deps = {
      messageModel: { query },
      messageService: { prepareUiMessages: async () => [] },
      serverDB: {},
      userId: 'creator',
    } as unknown as MessagesDeps;
    const state = createState();
    state.principal = {
      actor: {
        shareVisitor: {
          shareId: 'share',
          visitorScope: { provider: 'provider', workspaceId: 'ws' },
          visitorUserId: 'visitor',
        },
      },
    } as AgentState['principal'];
    await queryStepEntryMessages(deps, state);
    expect(renderFilesInfo(state.messages as UIChatMessage[])).toContain(
      'https://signed.test/files/u1/chart.png',
    );
    await queryMessagesFromDB(deps, state);
    for (const index of [1, 2])
      expect(query).toHaveBeenNthCalledWith(
        index,
        expect.anything(),
        expect.objectContaining({ attachmentOwner: { userId: 'visitor', workspaceId: 'ws' } }),
      );
  });

  it('hydrates step-entry messages with the same file URLs on every step', async () => {
    const deps = {
      messageModel: { query: vi.fn(async () => [userMessage()]) },
      messageService: { prepareUiMessages: vi.fn(async () => []) },
      serverDB: {},
      userId: 'user-1',
    } as unknown as MessagesDeps;

    const firstStep = createState();
    await queryStepEntryMessages(deps, firstStep);
    const secondStep = createState();
    await queryStepEntryMessages(deps, secondStep);

    const first = renderFilesInfo(firstStep.messages as UIChatMessage[]);
    const second = renderFilesInfo(secondStep.messages as UIChatMessage[]);

    expect(second).toBe(first);
    expect(first).toContain('url="https://app.example.com/f/file-image"');
    expect(first).toContain('url="https://app.example.com/f/file-doc"');
  });

  it('resolves model-read file URLs to the same URL on every read', async () => {
    const query = vi.fn(async (_params: unknown, options: QueryOptions) => {
      const message = userMessage();
      message.imageList = await Promise.all(
        message.imageList!.map(async (image) => ({
          ...image,
          url: await options.postProcessUrl(image.url, { fileType: 'image/png', id: image.id }),
        })),
      );
      message.fileList = await Promise.all(
        message.fileList!.map(async (file) => ({
          ...file,
          url: await options.postProcessUrl(file.url, { fileType: file.fileType, id: file.id }),
        })),
      );
      return [message];
    });
    const deps = {
      messageModel: { query },
      serverDB: {},
      userId: 'user-1',
    } as unknown as MessagesDeps;

    const first = renderFilesInfo(await queryMessagesFromDB(deps, createState()));
    const second = renderFilesInfo(await queryMessagesFromDB(deps, createState()));

    expect(second).toBe(first);
    expect(first).toContain('url="https://app.example.com/f/file-doc"');
  });
});
