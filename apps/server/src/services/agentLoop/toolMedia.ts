import { create } from '@bufbuild/protobuf';
import { MessageContentProcessor } from '@lobechat/context-engine';
import { isRecord } from '@lobechat/utils/object';

import type { ModelMessage } from '@/server/modules/AgentLoop/proto/loop_pb';
import { MaterialSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { invalid } from './state';

/** Only the two fields the legacy content processor consumes cross this
 * boundary. App state and the raw result never become message text. */
export function toolImages(images: unknown, messageId: string) {
  if (!Array.isArray(images)) return [];
  return images.flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.url !== 'string' ||
      !/^(?:https?:|data:image\/)/i.test(item.url)
    )
      return [];
    const mediaType = typeof item.mediaType === 'string' ? item.mediaType : undefined;
    return [
      create(MaterialSchema, {
        id: messageId,
        kind: 'tool-image',
        text: JSON.stringify({ url: item.url, mediaType }),
      }),
    ];
  });
}

/** Use the same processor on both live results and delayed user-role updates.
 * It strips duplicate markdown, handles unsupported formats and substitutes
 * media refs without copying a signed URL or data URI into plain text. */
export async function renderToolImages(
  message: ModelMessage,
  model: string,
  provider: string,
  vision: boolean,
) {
  const images = message.parts.filter((part) => part.kind === 'tool-image');
  if (!images.length) return message.content;
  if (message.role !== 'tool' && message.role !== 'user') invalid();
  const processor = new MessageContentProcessor({
    model,
    provider,
    isCanUseVision: () => vision,
  });
  const { messages } = await processor.process({
    initialState: { messages: [] },
    isAborted: false,
    messages: [
      {
        id: images[0].id || message.id,
        content: message.content,
        role: 'tool',
        pluginState: { images: images.map((item) => JSON.parse(item.text)) },
      },
    ],
    metadata: {},
  });
  return messages[0].content;
}
