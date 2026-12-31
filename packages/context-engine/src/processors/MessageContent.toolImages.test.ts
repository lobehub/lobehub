import type { UIChatMessage } from '@lobechat/types';
import { imageUrlToBase64 } from '@lobechat/utils/imageToBase64';
import { describe, expect, it, vi } from 'vitest';

import { createMediaFileRef } from '../const/mediaRef';
import type { PipelineContext } from '../types';
import { MessageContentProcessor } from './MessageContent';

vi.mock('@lobechat/utils/imageToBase64', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  imageUrlToBase64: vi.fn(),
}));

const imageUrl = 'https://app.lobehub.com/f/file_k9xykGzhcdG9';

const showNote = (...urls: string[]) =>
  `[To show people this result's image, copy into your reply: ${urls.map((url) => `![](${url})`).join(' ')}]`;

const createContext = (messages: UIChatMessage[]): PipelineContext => ({
  initialState: { messages: [] } as any,
  isAborted: false,
  messages,
  metadata: { maxTokens: 100_000, model: 'gpt-4o', provider: 'openai' },
});

const createProcessor = (vision: boolean) =>
  new MessageContentProcessor({
    fileContext: { enabled: false },
    isCanUseVision: () => vision,
    model: 'gpt-4o',
    provider: 'openai',
  });

/**
 * A tool message as an MCP `take_screenshot` call stores it: the text links the
 * uploaded image as markdown, and `pluginState` carries the processed blocks
 * plus the uploaded image on `images`.
 */
const createMcpScreenshotMessage = (url = imageUrl, text = 'Screenshot taken'): UIChatMessage =>
  ({
    content: `${text}\n\n![](${url})`,
    createdAt: Date.now(),
    id: 'tool-mcp-screenshot',
    plugin: { apiName: 'take_screenshot', arguments: '{}', identifier: 'poki-mcp', type: 'mcp' },
    pluginState: {
      content: [
        { text, type: 'text' },
        { data: url, mimeType: 'image/png', type: 'image' },
      ],
      images: [{ mediaType: 'image/png', url }],
      isError: false,
    },
    role: 'tool',
    tool_call_id: 'call_screenshot',
    updatedAt: Date.now(),
  }) as UIChatMessage;

describe('MessageContentProcessor MCP tool result images', () => {
  it('sends an MCP image to a vision model once, and says how to show it to people', async () => {
    const result = await createProcessor(true).process(
      createContext([createMcpScreenshotMessage()]),
    );

    expect(result.messages[0].tool_call_id).toBe('call_screenshot');
    expect(result.messages[0].content).toEqual([
      { text: `Screenshot taken\n\n${showNote(imageUrl)}`, type: 'text' },
      { image_url: { detail: 'auto', url: imageUrl }, type: 'image_url' },
    ]);
  });

  it('sends only the note and the image part when the MCP result has no other text', async () => {
    const result = await createProcessor(true).process(
      createContext([createMcpScreenshotMessage(imageUrl, '')]),
    );

    expect(result.messages[0].content).toEqual([
      { text: showNote(imageUrl), type: 'text' },
      { image_url: { detail: 'auto', url: imageUrl }, type: 'image_url' },
    ]);
  });

  it('gives a non-vision model the visual-analysis placeholder and the note', async () => {
    const result = await createProcessor(false).process(
      createContext([createMcpScreenshotMessage()]),
    );
    const content = result.messages[0].content as string;

    expect(content).toBe(
      `Screenshot taken\n\n[image omitted: native vision is not supported. Media ref: ${createMediaFileRef(
        { index: 0, messageId: 'tool-mcp-screenshot', type: 'image' },
      )}. Do not infer or describe the image. Use an available visual-analysis tool with this ref before answering.]\n\n${showNote(imageUrl)}`,
    );
  });

  it('keeps an MCP SVG out of the image parts a vision model is sent', async () => {
    const svgUrl = 'https://app.lobehub.com/f/file_svg';
    const message = createMcpScreenshotMessage(svgUrl);
    (message.pluginState as any).images = [{ mediaType: 'image/svg+xml', url: svgUrl }];

    const result = await createProcessor(true).process(createContext([message]));

    expect(result.messages[0].content).toBe(
      'Screenshot taken\n\n[image omitted: image/svg+xml is not a supported vision input format. Do not infer or describe the image. If the request depends on it, read the attached file with an available tool.]\n\n' +
        showNote(svgUrl),
    );
  });

  it('names every image of a result, whichever tool returned it', async () => {
    const second = 'https://edge.lobehub.com/f/file_second-1';
    const message = createMcpScreenshotMessage();
    // A device's readFile and the browser put the link in the state only.
    message.content = '[Image: shot.png]';
    (message.pluginState as any).images.push({ mediaType: 'image/png', url: second });

    const result = await createProcessor(true).process(createContext([message]));

    expect((result.messages[0].content as any)[0].text).toBe(
      `[Image: shot.png]\n\n${showNote(imageUrl, second)}`,
    );
  });

  it.each([
    'https://bucket.example.com/files/shot.png?X-Amz-Expires=7200&X-Amz-Signature=abc',
    // A share visitor's file opens only for the visitor.
    'https://app.lobehub.com/f/file_visitor?workspaceId=ws_1',
  ])('never offers a link others cannot open later: %s', async (url) => {
    const result = await createProcessor(true).process(
      createContext([createMcpScreenshotMessage(url)]),
    );

    expect((result.messages[0].content as any)[0]).toEqual({
      text: 'Screenshot taken',
      type: 'text',
    });
  });

  it('turns an image this process cannot load into a note instead of failing the request', async () => {
    // A desktop's local file-server URL, relayed to a server that cannot reach it
    const localUrl = 'http://127.0.0.1:33250/lobe-desktop-file/mcp/images/shot.png';
    vi.mocked(imageUrlToBase64).mockRejectedValueOnce(new Error('blocked private address'));

    const result = await createProcessor(true).process(
      createContext([createMcpScreenshotMessage(localUrl)]),
    );

    expect(result.messages[0].content).toEqual([
      { text: 'Screenshot taken', type: 'text' },
      {
        text: '[image omitted: it could not be loaded. Do not infer or describe the image; state that it cannot be inspected.]',
        type: 'text',
      },
    ]);
  });
});
