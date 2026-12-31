import { filesPrompts } from '@lobechat/prompts';
import { normalizeAudioDurationMs } from '@lobechat/token-estimator/audio';
import type { ChatAudioItem, MessageContentPart } from '@lobechat/types';
import { imageUrlToBase64 } from '@lobechat/utils/imageToBase64';
import { parseDataUri } from '@lobechat/utils/uriParser';
import { isDesktopLocalStaticServerUrl } from '@lobechat/utils/url';
import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import { createMediaFileRef } from '../const/mediaRef';
import type { PipelineContext, ProcessorOptions } from '../types';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    assistantMessagesProcessed?: number;
    messageContentProcessed?: number;
    toolMessagesProcessed?: number;
    userMessagesProcessed?: number;
  }
}

const log = debug('context-engine:processor:MessageContentProcessor');

/**
 * Placeholder injected in place of an `image_url` part when the target model
 * does not declare vision capability. Dropping the part silently loses the
 * conversational signal that an image ever existed, while leaving the raw part
 * in the payload causes provider-side 400s (e.g. DeepSeek rejects the
 * `image_url` variant outright — see ).
 */
export const VISION_DOWNGRADE_PLACEHOLDER =
  '[image omitted: native vision is not supported. Do not infer or describe the image. If the request depends on it, use an available visual-analysis tool before answering; otherwise state that the image cannot be inspected.]';

/**
 * AVIF must stay as a media ref even when the active model supports vision.
 * Model capability flags do not describe per-format support, while Analyze Media
 * normalizes AVIF at its request boundary.
 */
const requiresVisualAnalysis = (mediaType: unknown): boolean =>
  typeof mediaType === 'string' && mediaType.split(';', 1)[0].trim().toLowerCase() === 'image/avif';

/**
 * Image formats no vision API accepts. Agent-mode uploads skip the chat
 * file-type whitelist, so an SVG still lands in `imageList`; sending it as an
 * `image_url` part makes every request in that topic fail with a 400.
 * Provider-specific formats (e.g. HEIC on Gemini) stay with each provider's
 * context builder, and images without a known type keep the previous behavior.
 */
const NON_VISION_IMAGE_TYPES = new Set(['image/svg+xml']);

const getUnsupportedVisionImageType = (image: {
  mimeType?: string;
  url?: string;
}): string | undefined => {
  const mimeType =
    image.mimeType ||
    (typeof image.url === 'string' ? parseDataUri(image.url).mimeType : undefined);
  if (!mimeType) return;

  const normalized = mimeType.split(';', 1)[0].trim().toLowerCase();
  return NON_VISION_IMAGE_TYPES.has(normalized) ? normalized : undefined;
};

const createUnsupportedImageFormatPlaceholder = (mimeType: string) =>
  `[image omitted: ${mimeType} is not a supported vision input format. Do not infer or describe the image. If the request depends on it, read the attached file with an available tool.]`;

const escapeRegExp = (value: string) => value.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);

/**
 * Tool results that upload their images also link each one in their text, as
 * `![](url)` (MCP) or `![mediaType](url)` (heterogeneous agents). Once the image
 * itself is forwarded or replaced by a media ref, the link only invites the
 * model to fetch a URL it cannot open, and gives a non-vision model a signed URL
 * it could copy into a later tool call.
 */
const stripUploadedImageMarkdown = (content: string, images: Array<{ url: string }>): string => {
  let sanitized = content;

  for (const image of images) {
    sanitized = sanitized.replaceAll(
      new RegExp(String.raw`!\[[^\]\n]*\]\(${escapeRegExp(image.url)}\)`, 'g'),
      '',
    );
  }

  return sanitized.trim();
};

/** A stored file's `/f/<id>` link: it never expires, and anyone reading a reply can open it. */
const LASTING_FILE_URL = /^https?:\/\/[^\s#()/?]+\/f\/[\w-]+$/i;

/**
 * Tells the model how to show people the images a tool returned. It sees the
 * image but, with the link stripped above, not where it is stored, so an agent
 * asked to send its screenshot looked for an upload tool and then said it could
 * not. Only for lasting links: a signed one would be broken in the reply later.
 */
const createShowImageNote = (images: Array<{ url: string }>): string | undefined => {
  const links = images.flatMap(({ url }) => (LASTING_FILE_URL.test(url) ? [`![](${url})`] : []));
  if (links.length === 0) return;
  return `[To show people this result's image, copy into your reply: ${links.join(' ')}]`;
};

/**
 * Stands in for a tool-result image this process cannot load, e.g. a desktop's
 * local file-server URL when the context is built on the server.
 */
const TOOL_IMAGE_UNAVAILABLE_PLACEHOLDER =
  '[image omitted: it could not be loaded. Do not infer or describe the image; state that it cannot be inspected.]';

/**
 * Deserialize content string to message content parts
 * Returns null if content is not valid JSON array of parts
 */
const deserializeParts = (content: string): MessageContentPart[] | null => {
  try {
    const parsed = JSON.parse(content);
    // Validate it's an array with valid part structure
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.type) {
      return parsed as MessageContentPart[];
    }
  } catch {
    // Not JSON, treat as plain text
  }
  return null;
};

export interface FileContextConfig {
  /** Whether to enable file context injection */
  enabled?: boolean;
  /** Whether to include file URLs in file context prompts */
  includeFileUrl?: boolean;
  /**
   * Attachments sent as a preview plus file id because the request's attachment
   * budget is spent (see `planAttachmentPreviews`).
   */
  previewFileIds?: string[];
}

export interface MessageContentConfig {
  /** Whether `readAttachment` is in the request's tool set, so oversized file previews can name it */
  canReadAttachment?: boolean;
  /** File context configuration */
  fileContext?: FileContextConfig;
  /** Function to check if audio input is supported */
  isCanUseAudio?: (model: string, provider: string) => boolean | undefined;
  /** Function to check if video is supported */
  isCanUseVideo?: (model: string, provider: string) => boolean | undefined;
  /** Function to check if vision is supported */
  isCanUseVision?: (model: string, provider: string) => boolean | undefined;
  /** Model name */
  model: string;
  /** Provider name */
  provider: string;
}

export interface UserMessageContentPart {
  audio_url?: {
    codec?: string;
    durationMs?: number;
    mimeType?: string;
    url: string;
  };
  googleThoughtSignature?: string;
  image_url?: {
    detail?: string;
    url: string;
  };
  signature?: string;
  text?: string;
  thinking?: string;
  type: 'text' | 'image_url' | 'thinking' | 'video_url' | 'audio_url';
  video_url?: {
    url: string;
  };
}

/**
 * Message Content Processor
 * Responsible for handling content format conversion of user and assistant messages
 */
export class MessageContentProcessor extends BaseProcessor {
  readonly name = 'MessageContentProcessor';

  private readonly previewFileIds?: ReadonlySet<string>;

  constructor(
    private config: MessageContentConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
    const previewFileIds = config.fileContext?.previewFileIds;
    if (previewFileIds?.length) this.previewFileIds = new Set(previewFileIds);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const clonedContext = this.cloneContext(context);

    let processedCount = 0;
    let userMessagesProcessed = 0;
    let assistantMessagesProcessed = 0;
    let toolMessagesProcessed = 0;

    // Process the content of each message
    for (let i = 0; i < clonedContext.messages.length; i++) {
      const message = clonedContext.messages[i];

      try {
        let updatedMessage = message;

        if (message.role === 'user') {
          updatedMessage = await this.processUserMessage(message);
          if (updatedMessage !== message) {
            userMessagesProcessed++;
            processedCount++;
          }
        } else if (message.role === 'assistant') {
          updatedMessage = await this.processAssistantMessage(message);
          if (updatedMessage !== message) {
            assistantMessagesProcessed++;
            processedCount++;
          }
        } else if (message.role === 'tool') {
          updatedMessage = await this.processToolMessage(message);
          if (updatedMessage !== message) {
            toolMessagesProcessed++;
            processedCount++;
          }
        }

        if (updatedMessage !== message) {
          clonedContext.messages[i] = updatedMessage;
          log(`Processed message content ${message.id}, role: ${message.role}`);
        }
      } catch (error) {
        log.extend('error')(`Error processing message ${message.id} content: ${error}`);
        // Continue processing other messages
      }
    }

    // Update metadata
    clonedContext.metadata.messageContentProcessed = processedCount;
    clonedContext.metadata.userMessagesProcessed = userMessagesProcessed;
    clonedContext.metadata.assistantMessagesProcessed = assistantMessagesProcessed;
    clonedContext.metadata.toolMessagesProcessed = toolMessagesProcessed;

    log(
      `Message content processing completed, processed ${processedCount} messages (user: ${userMessagesProcessed}, assistant: ${assistantMessagesProcessed}, tool: ${toolMessagesProcessed})`,
    );

    return this.markAsExecuted(clonedContext);
  }

  /**
   * Process user message content
   */
  private async processUserMessage(message: any): Promise<any> {
    // Check if images, videos or files need processing
    const hasImages = message.imageList && message.imageList.length > 0;
    const hasVideos = message.videoList && message.videoList.length > 0;
    const hasAudios = message.audioList && message.audioList.length > 0;
    const hasFiles = message.fileList && message.fileList.length > 0;

    const canUseVision = !!this.config.isCanUseVision?.(this.config.model, this.config.provider);
    const canUseVideo = !!this.config.isCanUseVideo?.(this.config.model, this.config.provider);
    const canUseAudio = !!this.config.isCanUseAudio?.(this.config.model, this.config.provider);

    // Historical messages may already be stored in multimodal parts form
    // (content is an array of {type, text|image_url|video_url}). Those parts
    // bypass the legacy `imageList` path and must still be downgraded when
    // the target model lacks vision.
    const contentIsArray = Array.isArray(message.content);
    const arrayImageUrlCount = contentIsArray
      ? (message.content as any[]).filter((p) => p?.type === 'image_url').length
      : 0;
    const needsArrayRewrite = contentIsArray && arrayImageUrlCount > 0 && !canUseVision;

    // Fast path: nothing to transform — plain text content passes through.
    if (!hasImages && !hasVideos && !hasAudios && !hasFiles && !needsArrayRewrite) {
      return {
        ...message,
        content: message.content,
      };
    }

    const contentParts: UserMessageContentPart[] = [];

    // Normalize to a text string. Historical messages may already be in
    // multimodal parts form (`content` is an array) — naive string
    // concatenation coerces the array via `toString()` and produces
    // `[object Object]` garbage. Extract text parts instead.
    let textContent = '';
    if (typeof message.content === 'string') {
      textContent = message.content;
    } else if (Array.isArray(message.content)) {
      textContent = message.content
        .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
        .map((part: any) => part.text)
        .join('\n\n');
    }

    // Count images that need to be replaced by a placeholder. Both legacy
    // `imageList` attachments and `image_url` parts already inside `content`
    // are downgraded when the target model has no vision capability.
    //
    // The placeholder is injected immediately after the user's own text and
    // before the SYSTEM CONTEXT block, because it stands in for an image the
    // user actually sent — keeping it adjacent to the user text preserves the
    // conversational flow rather than stranding it after system metadata.
    const imageDowngradeCount =
      (!canUseVision && hasImages ? message.imageList.length : 0) +
      (!canUseVision ? arrayImageUrlCount : 0);

    const unsupportedImageTypes: string[] = [];
    const visionImageList = canUseVision
      ? (message.imageList || []).filter((image: { mimeType?: string; url?: string }) => {
          const unsupportedType = getUnsupportedVisionImageType(image);
          if (unsupportedType) unsupportedImageTypes.push(unsupportedType);
          return !unsupportedType;
        })
      : [];

    const placeholders = [
      ...Array.from({ length: imageDowngradeCount }, () => VISION_DOWNGRADE_PLACEHOLDER),
      ...unsupportedImageTypes.map(createUnsupportedImageFormatPlaceholder),
    ].join('\n');

    if (placeholders) {
      textContent = textContent ? `${textContent}\n\n${placeholders}` : placeholders;
    }

    // Add file context (if file context is enabled and has files, images, videos or audios)
    if ((hasFiles || hasImages || hasVideos || hasAudios) && this.config.fileContext?.enabled) {
      const filesContext = filesPrompts({
        // File access URLs are needed by sandbox/code tools that fetch attachments from text.
        // Call sites can still disable them for environments such as desktop local files.
        addUrl: this.config.fileContext.includeFileUrl ?? true,
        audioList: message.audioList || [],
        canReadAttachment: this.config.canReadAttachment,
        fileList: message.fileList,
        imageList: message.imageList || [],
        messageId: message.id,
        previewFileIds: this.previewFileIds,
        videoList: message.videoList || [],
      });

      if (filesContext) {
        textContent = (textContent + '\n\n' + filesContext).trim();
      }
    }

    // Add text part
    if (textContent) {
      contentParts.push({
        text: textContent,
        type: 'text',
      });
    }

    // Process image content (legacy imageList path)
    if (visionImageList.length > 0) {
      const imageContentParts = await this.processImageList(visionImageList);
      contentParts.push(...imageContentParts);
    }

    // Preserve existing image_url parts from array content if vision is supported
    if (contentIsArray && arrayImageUrlCount > 0 && canUseVision) {
      for (const part of message.content as UserMessageContentPart[]) {
        if (part?.type === 'image_url') contentParts.push(part);
      }
    }

    // Process video content
    if (hasVideos && canUseVideo) {
      const videoContentParts = await this.processVideoList(message.videoList || []);
      contentParts.push(...videoContentParts);
    }

    // Process audio content
    if (hasAudios && canUseAudio) {
      const audioContentParts = await this.processAudioList(message.audioList || []);
      contentParts.push(...audioContentParts);
    }

    // Explicitly return fields, keeping only necessary message fields
    const hasFileContext =
      (hasFiles || hasImages || hasVideos || hasAudios) && this.config.fileContext?.enabled;
    const hasVisionContent = (visionImageList.length > 0 || arrayImageUrlCount > 0) && canUseVision;
    const hasVideoContent = hasVideos && canUseVideo;
    const hasAudioContent = hasAudios && canUseAudio;

    // If only text content and no file context added and no vision/video/audio content, return plain text
    if (
      contentParts.length === 1 &&
      contentParts[0].type === 'text' &&
      !hasFileContext &&
      !hasVisionContent &&
      !hasVideoContent &&
      !hasAudioContent
    ) {
      return {
        content: contentParts[0].text,
        createdAt: message.createdAt,
        id: message.id,
        meta: message.meta,
        role: message.role,
        updatedAt: message.updatedAt,
        // Keep other potentially needed fields, but remove processed file-related fields
        ...(message.tools && { tools: message.tools }),
        ...(message.tool_calls && { tool_calls: message.tool_calls }),
        ...(message.tool_call_id && { tool_call_id: message.tool_call_id }),
        ...(message.name && { name: message.name }),
      };
    }

    // Return structured content
    return {
      content: contentParts,
      createdAt: message.createdAt,
      id: message.id,
      meta: message.meta,
      role: message.role,
      updatedAt: message.updatedAt,
      // Keep other potentially needed fields, but remove processed file-related fields
      ...(message.tools && { tools: message.tools }),
      ...(message.tool_calls && { tool_calls: message.tool_calls }),
      ...(message.tool_call_id && { tool_call_id: message.tool_call_id }),
      ...(message.name && { name: message.name }),
    };
  }

  /**
   * Process assistant message content
   */
  private async processAssistantMessage(message: any): Promise<any> {
    const canUseVision = !!this.config.isCanUseVision?.(this.config.model, this.config.provider);

    // Priority 1: Check if there is reasoning content with signature (thinking mode)
    const shouldIncludeThinking = message.reasoning && !!message.reasoning?.signature;

    if (shouldIncludeThinking) {
      const contentParts: UserMessageContentPart[] = [
        {
          signature: message.reasoning!.signature,
          // Signature-only reasoning (e.g. Claude 5 `thinking.display: 'omitted'`)
          // has no thinking text. Emit an explicit empty string instead of
          // `undefined`, which JSON serialization drops entirely — strict
          // Anthropic-compatible endpoints (e.g. DeepSeek) reject thinking parts
          // missing the `thinking` field with 400 `missing field 'thinking'`.
          thinking: message.reasoning!.content ?? '',
          type: 'thinking',
        },
        {
          text: message.content,
          type: 'text',
        },
      ];

      return {
        ...message,
        content: contentParts,
      };
    }

    // Priority 2: Check if reasoning content is multimodal
    const hasMultimodalReasoning = message.reasoning?.isMultimodal && message.reasoning?.content;

    if (hasMultimodalReasoning) {
      const reasoningParts = deserializeParts(message.reasoning.content);
      if (reasoningParts) {
        // Convert reasoning multimodal parts to plain text
        const reasoningText = reasoningParts
          .map((part) => {
            if (part.type === 'text') return part.text;
            if (part.type === 'image') return `[Image: ${part.image}]`;
            return '';
          })
          .join('\n');

        // Update reasoning to plain text
        const updatedMessage = {
          ...message,
          reasoning: {
            ...message.reasoning,
            content: reasoningText,
            isMultimodal: false, // Convert to non-multimodal
          },
        };

        // Handle main content based on whether it's multimodal
        if (message.metadata?.isMultimodal && message.content) {
          const contentParts = deserializeParts(message.content);
          if (contentParts) {
            const convertedParts = this.convertMessagePartsToContentParts(
              contentParts,
              canUseVision,
            );
            return {
              ...updatedMessage,
              content: convertedParts,
            };
          }
        }

        return updatedMessage;
      }
    }

    // Priority 3: Check if message content is multimodal
    const hasMultimodalContent = message.metadata?.isMultimodal && message.content;

    if (hasMultimodalContent) {
      const parts = deserializeParts(message.content);
      if (parts) {
        const contentParts = this.convertMessagePartsToContentParts(parts, canUseVision);
        return { ...message, content: contentParts };
      }
    }

    // Priority 4: Check if there are images (legacy imageList field)
    const hasImages = message.imageList && message.imageList.length > 0;

    if (hasImages && canUseVision) {
      // Create structured content
      const contentParts: UserMessageContentPart[] = [];

      if (message.content) {
        contentParts.push({
          text: message.content,
          type: 'text',
        });
      }

      // Process image content
      const imageContentParts = await this.processImageList(message.imageList || []);
      contentParts.push(...imageContentParts);

      return { ...message, content: contentParts };
    }

    // Vision not supported but assistant message carries images — surface a
    // textual placeholder so downstream models still see that images existed.
    if (hasImages && !canUseVision) {
      const placeholders = Array.from(
        { length: message.imageList.length },
        () => VISION_DOWNGRADE_PLACEHOLDER,
      ).join('\n');
      const text = message.content ? `${message.content}\n\n${placeholders}` : placeholders;
      return { ...message, content: text };
    }

    // Regular assistant message, return plain text content
    return {
      ...message,
      content: message.content,
    };
  }

  /**
   * Process tool message content.
   *
   * Tool messages carry the results of tool calls. When a tool returns images
   * (e.g. `readFile` on an image file), they're carried on `pluginState.images`
   * — the same convention as the CC `Read`-on-image echo, where each entry is
   * `{ url, mediaType, ... }` after upload. Convert them to `image_url` content
   * parts so vision-capable models can actually inspect the tool result, and
   * downgrade to text-only when the active model lacks vision — non-vision
   * providers reject `image_url` parts outright.
   *
   * `pluginState` (not `imageList`) is used because the builtin-tool result
   * pipeline already persists `result.state` onto the tool message's
   * `pluginState`, so no extra wiring is needed to carry tool-produced images.
   *
   * Tool messages MUST keep `tool_call_id` (and `name`): providers pair the
   * result with the originating tool call by it.
   */
  private async processToolMessage(message: any): Promise<any> {
    const rawImages = message.pluginState?.images;

    // Forward provider-readable HTTP(S) and inline image URLs to vision models.
    // Pre-upload entries (`data` without `url`) and legacy non-http(s) URLs
    // (e.g. desktop-only `localfile://` previews) cannot reach the send path.
    const images = Array.isArray(rawImages)
      ? rawImages.flatMap((image: any, index: number) =>
          typeof image?.url === 'string' && /^(?:data:image\/|https?:)/i.test(image.url)
            ? [{ ...image, sourceIndex: index }]
            : [],
        )
      : [];

    // Fast path: no usable images — plain text tool result passes through unchanged.
    if (images.length === 0) return message;

    const canUseVision = !!this.config.isCanUseVision?.(this.config.model, this.config.provider);
    const fallbackImages = canUseVision
      ? images.filter((image) => requiresVisualAnalysis(image.mediaType))
      : images;
    // Formats no vision API accepts (e.g. an MCP tool's SVG) stay out of the
    // image parts: one would fail this request and every later one in the topic.
    const unsupportedImageTypes: string[] = [];
    const visionImages = canUseVision
      ? images.filter((image) => {
          if (requiresVisualAnalysis(image.mediaType)) return false;
          const unsupportedType = getUnsupportedVisionImageType({
            mimeType: typeof image.mediaType === 'string' ? image.mediaType : undefined,
            url: image.url,
          });
          if (unsupportedType) unsupportedImageTypes.push(unsupportedType);
          return !unsupportedType;
        })
      : [];

    // Normalize text content (historical messages may already be multimodal).
    let textContent = '';
    if (typeof message.content === 'string') {
      textContent = message.content;
    } else if (Array.isArray(message.content)) {
      textContent = message.content
        .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
        .map((part: any) => part.text)
        .join('\n\n');
    }

    // Every forwarded image arrives as an image part or a media ref, so its
    // markdown link leaves the text: the model gets the image once, never a
    // URL to fetch. A lasting link comes back below, with what it is for.
    let processedTextContent = stripUploadedImageMarkdown(textContent, images);

    // Native vision unavailable or image format unsupported: surface stable
    // opaque refs so the model can call the visual-analysis fallback.
    // The signed URL stays out of model-visible text, which prevents the model
    // from copying opaque image data between tool calls.
    if (fallbackImages.length > 0) {
      const placeholders = fallbackImages
        .map(({ sourceIndex, url }) => {
          // Inline image data is safe to send as a structured vision input but
          // must never be copied into text or exposed as a reusable media ref.
          if (!message.id || !/^https?:/i.test(url)) return VISION_DOWNGRADE_PLACEHOLDER;

          const ref = createMediaFileRef({
            index: sourceIndex,
            messageId: message.id,
            type: 'image',
          });

          return `[image omitted: native vision is not supported. Media ref: ${ref}. Do not infer or describe the image. Use an available visual-analysis tool with this ref before answering.]`;
        })
        .join('\n');
      processedTextContent = processedTextContent
        ? `${processedTextContent}\n\n${placeholders}`
        : placeholders;
    }

    if (unsupportedImageTypes.length > 0) {
      const placeholders = unsupportedImageTypes
        .map(createUnsupportedImageFormatPlaceholder)
        .join('\n');
      processedTextContent = processedTextContent
        ? `${processedTextContent}\n\n${placeholders}`
        : placeholders;
    }

    const showImageNote = createShowImageNote(images);
    if (showImageNote) {
      processedTextContent = processedTextContent
        ? `${processedTextContent}\n\n${showImageNote}`
        : showImageNote;
    }

    if (visionImages.length === 0) return { ...message, content: processedTextContent };

    const contentParts: UserMessageContentPart[] = [];

    if (processedTextContent) {
      contentParts.push({ text: processedTextContent, type: 'text' });
    }

    contentParts.push(...(await this.processToolImages(visionImages)));

    return { ...message, content: contentParts };
  }

  /**
   * A tool result's image that cannot be loaded here (a desktop's local
   * file-server URL relayed to the server) becomes a text note: one unreadable
   * image must not fail the whole request, and every later one in the topic.
   */
  private async processToolImages(images: any[]): Promise<UserMessageContentPart[]> {
    return Promise.all(
      images.map(async (image) => {
        try {
          const [part] = await this.processImageList([image]);
          return part;
        } catch (error) {
          log('Tool result image could not be loaded: %O', error);
          return {
            text: TOOL_IMAGE_UNAVAILABLE_PLACEHOLDER,
            type: 'text',
          } as UserMessageContentPart;
        }
      }),
    );
  }

  /**
   * Convert MessageContentPart[] (internal format) to OpenAI-compatible UserMessageContentPart[]
   *
   * When `canUseVision` is false, image parts are replaced by a text placeholder
   * so the conversation history still signals that an image was present without
   * including `image_url` content that non-vision providers reject.
   */
  private convertMessagePartsToContentParts(
    parts: MessageContentPart[],
    canUseVision: boolean,
  ): UserMessageContentPart[] {
    const contentParts: UserMessageContentPart[] = [];

    for (const part of parts) {
      if (part.type === 'text') {
        contentParts.push({
          googleThoughtSignature: part.thoughtSignature,
          text: part.text,
          type: 'text',
        });
      } else if (part.type === 'image') {
        if (canUseVision) {
          // Images are already in S3 URL format, no conversion needed
          contentParts.push({
            googleThoughtSignature: part.thoughtSignature,
            image_url: { detail: 'auto', url: part.image },
            type: 'image_url',
          });
        } else {
          contentParts.push({
            googleThoughtSignature: part.thoughtSignature,
            text: VISION_DOWNGRADE_PLACEHOLDER,
            type: 'text',
          });
        }
      }
    }

    return contentParts;
  }

  /**
   * Process image list
   */
  private async processImageList(imageList: any[]): Promise<UserMessageContentPart[]> {
    if (!imageList || imageList.length === 0) {
      return [];
    }

    return Promise.all(
      imageList.map(async (image) => {
        const { type } = parseDataUri(image.url);

        let processedUrl = image.url;
        if (type === 'url' && isDesktopLocalStaticServerUrl(image.url)) {
          const { base64, mimeType } = await imageUrlToBase64(image.url);
          processedUrl = `data:${mimeType};base64,${base64}`;
        }

        return {
          image_url: { detail: 'auto', url: processedUrl },
          type: 'image_url',
        } as UserMessageContentPart;
      }),
    );
  }

  /**
   * Process video list
   */
  private async processVideoList(videoList: any[]): Promise<UserMessageContentPart[]> {
    if (!videoList || videoList.length === 0) {
      return [];
    }

    return videoList.map((video) => {
      return {
        type: 'video_url',
        video_url: { url: video.url },
      } as UserMessageContentPart;
    });
  }

  /**
   * Process audio list
   */
  private async processAudioList(audioList: ChatAudioItem[]): Promise<UserMessageContentPart[]> {
    if (!audioList || audioList.length === 0) {
      return [];
    }

    return audioList.map((audio) => {
      const durationMs = normalizeAudioDurationMs(audio.durationMs);

      return {
        audio_url: {
          ...(audio.codec ? { codec: audio.codec } : {}),
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(audio.mimeType ? { mimeType: audio.mimeType } : {}),
          url: audio.url,
        },
        type: 'audio_url',
      } as UserMessageContentPart;
    });
  }

  /**
   * Validate content part format
   */
  private validateContentPart(part: UserMessageContentPart): boolean {
    if (!part || !part.type) return false;

    switch (part.type) {
      case 'text': {
        return typeof part.text === 'string';
      }
      case 'image_url': {
        return !!(part.image_url && part.image_url.url);
      }
      case 'thinking': {
        return !!(part.thinking && part.signature);
      }
      case 'video_url': {
        return !!(part.video_url && part.video_url.url);
      }
      case 'audio_url': {
        return !!(
          part.audio_url &&
          part.audio_url.url &&
          (part.audio_url.durationMs === undefined ||
            normalizeAudioDurationMs(part.audio_url.durationMs) === part.audio_url.durationMs)
        );
      }
      default: {
        return false;
      }
    }
  }
}
