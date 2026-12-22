/**
 * @vitest-environment node
 */
import type { AgentState } from '@lobechat/agent-runtime';
import { filesPrompts } from '@lobechat/prompts';
import type { UIChatMessage } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type MessagesDeps, queryMessagesFromDB, queryStepEntryMessages } from '../messages';

// Storage signs a new URL each time it is asked (`X-Amz-Date` / `X-Amz-Signature`
// move with the clock); the file proxy URL depends only on the file id.
const { signCount } = vi.hoisted(() => ({ signCount: { value: 0 } }));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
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
