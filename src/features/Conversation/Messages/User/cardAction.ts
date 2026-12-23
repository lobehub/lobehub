import { A2uiApiName, A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import type { UIChatMessage } from '@lobechat/types';
import { type ActionField, parseActionMessage, readActionMessage } from '@lobehub/a2ui/action';
import { A2UI_CATALOG_ID, A2UI_VERSION } from '@lobehub/a2ui/constants';
import type { A2uiSurfaceRecord } from '@lobehub/a2ui/types';

import {
  inlineFencesOf,
  parseInlineSurface,
  parseInlineSurfaceId,
} from '@/features/Conversation/Markdown/plugins/LobeA2ui/inlineSurface';

export interface CardAction {
  fields: ActionField[];
  surfaceId: string;
  text: string;
  title?: string;
}

const formatValue = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

export const readCardAction = (
  content: string | undefined,
  surface?: A2uiSurfaceRecord,
): CardAction | undefined => {
  if (!content) return;
  const read = readActionMessage(content, surface ? [surface] : undefined);
  if (!read) return;

  const text = read.action.userMessage || read.action.name;
  return {
    fields: read.fields.filter((field) => formatValue(field.value).trim() !== text.trim()),
    surfaceId: read.action.surfaceId,
    text,
    title: read.title,
  };
};

export const cardActionCopyText = (content: string): string => {
  const action = readCardAction(content);
  if (!action) return content;

  return [
    action.text,
    ...action.fields.map((field) => `${field.label}: ${formatValue(field.value)}`),
  ].join('\n');
};

export const formatCardActionValue = formatValue;

type CardMessage = Pick<UIChatMessage, 'content' | 'id' | 'plugin' | 'pluginState' | 'role'>;

const INLINE_RECORD_CACHE_SIZE = 32;
const inlineRecords = new Map<string, A2uiSurfaceRecord | undefined>();

const readInlineRecord = (content: string, surfaceId: string, index: number) => {
  const key = `${surfaceId}\u0000${content}`;
  if (inlineRecords.has(key)) return inlineRecords.get(key);

  const body = inlineFencesOf(content)[index]?.body;
  const operations = body ? parseInlineSurface(body, { lenient: true, surfaceId }) : undefined;
  const record: A2uiSurfaceRecord | undefined = operations && {
    catalogId: A2UI_CATALOG_ID,
    fallback: '',
    operations,
    surfaceId,
    version: A2UI_VERSION,
  };

  if (inlineRecords.size >= INLINE_RECORD_CACHE_SIZE)
    inlineRecords.delete(inlineRecords.keys().next().value!);
  inlineRecords.set(key, record);
  return record;
};

const findInlineSurface = (messages: readonly CardMessage[], surfaceId: string) => {
  const inline = parseInlineSurfaceId(surfaceId);
  if (!inline) return;
  const message = messages.find((item) => item.id === inline.messageId);
  if (!message?.content) return;
  return readInlineRecord(message.content, surfaceId, inline.index);
};

export const findSurfaceActionMessage = (
  messages: readonly Pick<UIChatMessage, 'content' | 'role'>[],
  surfaceId: string,
): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const { content, role } = messages[index]!;
    if (role === 'user' && content && parseActionMessage(content)?.surfaceId === surfaceId)
      return content;
  }
};

export const findCardSurface = (
  messages: readonly CardMessage[],
  surfaceId: string,
): A2uiSurfaceRecord | undefined => {
  const inline = findInlineSurface(messages, surfaceId);
  if (inline) return inline;

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (
      message.role !== 'tool' ||
      message.plugin?.identifier !== A2uiIdentifier ||
      message.plugin.apiName !== A2uiApiName.renderUI
    )
      continue;
    const surface = (message.pluginState as { surface?: A2uiSurfaceRecord } | undefined)?.surface;
    if (surface?.surfaceId === surfaceId) return surface;
  }
};
