import { isRecord, pickNonEmptyString, pickTrimmedString } from '@lobechat/utils/object';

export interface TelegramRichMediaDescriptor {
  fileId: string;
  mimeType?: string;
  name?: string;
  size?: number;
  type: 'audio' | 'file' | 'image' | 'video';
}

const pickNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * Flatten a Telegram Bot API 10.1+ `RichText` value into plain readable text.
 * Supports every documented inline rich text variant and falls back to reading
 * `.text` on unknown future object variants so newer Telegram payloads are not
 * silently dropped.
 */
export const extractTelegramRichText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(extractTelegramRichText).join('');
  if (!isRecord(value)) return '';

  switch (value.type) {
    case 'anchor': {
      return '';
    }
    case 'custom_emoji': {
      return pickNonEmptyString(value.alternative_text) ?? '';
    }
    case 'mathematical_expression': {
      return pickNonEmptyString(value.expression) ?? '';
    }
    case 'url': {
      const label = extractTelegramRichText(value.text);
      return label || pickNonEmptyString(value.url) || '';
    }
    default: {
      if ('text' in value) return extractTelegramRichText(value.text);
      return '';
    }
  }
};

const extractRichCaption = (caption: unknown): string => {
  if (!isRecord(caption)) return '';
  const text = extractTelegramRichText(caption.text).trim();
  const credit = extractTelegramRichText(caption.credit).trim();
  if (text && credit) return `${text} (${credit})`;
  return text || credit;
};

const extractRichListItem = (item: unknown): string => {
  if (!isRecord(item)) return '';
  const body = Array.isArray(item.blocks)
    ? item.blocks.map(extractRichBlock).filter(Boolean).join('\n')
    : '';
  const trimmed = body.trim();
  if (!trimmed) return '';

  const checkbox = item.has_checkbox ? (item.is_checked ? '[x] ' : '[ ] ') : '';
  const label = pickTrimmedString(item.label);
  const prefix = label ? `${label} ` : '- ';
  return `${prefix}${checkbox}${trimmed}`;
};

const extractRichTable = (block: Record<PropertyKey, unknown>): string => {
  const rows = Array.isArray(block.cells)
    ? block.cells
        .map((row) =>
          Array.isArray(row)
            ? row
                .map((cell) =>
                  isRecord(cell) && 'text' in cell ? extractTelegramRichText(cell.text).trim() : '',
                )
                .join(' | ')
            : '',
        )
        .filter((row) => row.trim().length > 0)
    : [];
  const tableText = rows.join('\n');
  const captionText = extractTelegramRichText(block.caption).trim();
  if (captionText && tableText) return `${captionText}\n${tableText}`;
  return captionText || tableText;
};

const extractRichBlock = (block: unknown): string => {
  if (!isRecord(block)) return '';

  switch (block.type) {
    case 'anchor':
    case 'divider': {
      return '';
    }
    case 'paragraph':
    case 'footer':
    case 'thinking':
    case 'heading':
    case 'pre': {
      return extractTelegramRichText(block.text).trim();
    }
    case 'mathematical_expression': {
      return pickTrimmedString(block.expression) ?? '';
    }
    case 'list': {
      if (!Array.isArray(block.items)) return '';
      return block.items.map(extractRichListItem).filter(Boolean).join('\n');
    }
    case 'blockquote': {
      const content = Array.isArray(block.blocks)
        ? block.blocks.map(extractRichBlock).filter(Boolean).join('\n\n')
        : '';
      const credit = extractTelegramRichText(block.credit).trim();
      return [content, credit].filter(Boolean).join('\n');
    }
    case 'pullquote': {
      const content = extractTelegramRichText(block.text).trim();
      const credit = extractTelegramRichText(block.credit).trim();
      return [content, credit].filter(Boolean).join('\n');
    }
    case 'collage':
    case 'slideshow': {
      const content = Array.isArray(block.blocks)
        ? block.blocks.map(extractRichBlock).filter(Boolean).join('\n\n')
        : '';
      const caption = extractRichCaption(block.caption);
      return [content, caption].filter(Boolean).join('\n\n');
    }
    case 'table': {
      return extractRichTable(block);
    }
    case 'details': {
      const summary = extractTelegramRichText(block.summary).trim();
      const content = Array.isArray(block.blocks)
        ? block.blocks.map(extractRichBlock).filter(Boolean).join('\n\n')
        : '';
      return [summary, content].filter(Boolean).join('\n');
    }
    case 'map':
    case 'animation':
    case 'audio':
    case 'document':
    case 'photo':
    case 'video':
    case 'voice_note': {
      return extractRichCaption(block.caption);
    }
    default: {
      // Forward-compatibility for newly introduced block types that carry
      // `text`, `blocks`, or `caption`.
      const parts: string[] = [];
      if ('text' in block) {
        const text = extractTelegramRichText(block.text).trim();
        if (text) parts.push(text);
      }
      if (Array.isArray(block.blocks)) {
        const nested = block.blocks.map(extractRichBlock).filter(Boolean).join('\n\n');
        if (nested) parts.push(nested);
      }
      if ('caption' in block) {
        const caption = extractRichCaption(block.caption);
        if (caption) parts.push(caption);
      }
      return parts.join('\n\n');
    }
  }
};

/**
 * Extract readable text from a Telegram Bot API 10.1+ `rich_message` object.
 * Returns `undefined` when the payload is absent or yields no text.
 */
export const extractTelegramRichMessageText = (richMessage: unknown): string | undefined => {
  if (!isRecord(richMessage) || !Array.isArray(richMessage.blocks)) return undefined;
  const text = richMessage.blocks.map(extractRichBlock).filter(Boolean).join('\n\n').trim();
  return text || undefined;
};

const collectRichBlockMedia = (
  blocks: unknown[],
  result: TelegramRichMediaDescriptor[],
  seenFileIds: Set<string>,
): void => {
  const push = (descriptor: TelegramRichMediaDescriptor) => {
    if (seenFileIds.has(descriptor.fileId)) return;
    seenFileIds.add(descriptor.fileId);
    result.push(descriptor);
  };

  for (const block of blocks) {
    if (!isRecord(block)) continue;

    switch (block.type) {
      case 'list': {
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (isRecord(item) && Array.isArray(item.blocks)) {
              collectRichBlockMedia(item.blocks, result, seenFileIds);
            }
          }
        }
        break;
      }
      case 'blockquote':
      case 'collage':
      case 'slideshow':
      case 'details': {
        if (Array.isArray(block.blocks)) {
          collectRichBlockMedia(block.blocks, result, seenFileIds);
        }
        break;
      }
      case 'photo': {
        if (Array.isArray(block.photo) && block.photo.length > 0) {
          const largest = block.photo.at(-1);
          if (isRecord(largest)) {
            const fileId = pickNonEmptyString(largest.file_id);
            if (fileId) {
              push({
                fileId,
                size: pickNumber(largest.file_size),
                type: 'image',
              });
            }
          }
        }
        break;
      }
      case 'animation': {
        if (isRecord(block.animation)) {
          const fileId = pickNonEmptyString(block.animation.file_id);
          if (fileId) {
            const mimeType = pickNonEmptyString(block.animation.mime_type);
            push({
              fileId,
              mimeType,
              name: pickNonEmptyString(block.animation.file_name),
              size: pickNumber(block.animation.file_size),
              type: mimeType?.startsWith('image/') ? 'image' : 'video',
            });
          }
        }
        break;
      }
      case 'video': {
        if (isRecord(block.video)) {
          const fileId = pickNonEmptyString(block.video.file_id);
          if (fileId) {
            push({
              fileId,
              mimeType: pickNonEmptyString(block.video.mime_type),
              name: pickNonEmptyString(block.video.file_name),
              size: pickNumber(block.video.file_size),
              type: 'video',
            });
          }
        }
        break;
      }
      case 'audio': {
        if (isRecord(block.audio)) {
          const fileId = pickNonEmptyString(block.audio.file_id);
          if (fileId) {
            push({
              fileId,
              mimeType: pickNonEmptyString(block.audio.mime_type),
              name: pickNonEmptyString(block.audio.file_name),
              size: pickNumber(block.audio.file_size),
              type: 'audio',
            });
          }
        }
        break;
      }
      case 'voice_note': {
        if (isRecord(block.voice_note)) {
          const fileId = pickNonEmptyString(block.voice_note.file_id);
          if (fileId) {
            push({
              fileId,
              mimeType: pickNonEmptyString(block.voice_note.mime_type),
              size: pickNumber(block.voice_note.file_size),
              type: 'audio',
            });
          }
        }
        break;
      }
      case 'document': {
        if (isRecord(block.document)) {
          const fileId = pickNonEmptyString(block.document.file_id);
          if (fileId) {
            push({
              fileId,
              mimeType: pickNonEmptyString(block.document.mime_type),
              name: pickNonEmptyString(block.document.file_name),
              size: pickNumber(block.document.file_size),
              type: 'file',
            });
          }
        }
        break;
      }
      default: {
        break;
      }
    }
  }
};

/**
 * Extract downloadable media descriptors from a Telegram Bot API 10.1+
 * `rich_message` object (including media nested inside lists, collages,
 * blockquotes, and collapsible details blocks).
 */
export const extractTelegramRichMessageMedia = (
  richMessage: unknown,
): TelegramRichMediaDescriptor[] => {
  if (!isRecord(richMessage) || !Array.isArray(richMessage.blocks)) return [];
  const result: TelegramRichMediaDescriptor[] = [];
  collectRichBlockMedia(richMessage.blocks, result, new Set());
  return result;
};
