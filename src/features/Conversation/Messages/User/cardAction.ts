import { A2uiApiName, A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import type { UIChatMessage } from '@lobechat/types';
import { type ActionField, readActionMessage } from '@lobehub/a2ui/action';
import type { A2uiSurfaceRecord } from '@lobehub/a2ui/types';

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

export const findCardSurface = (
  messages: readonly Pick<UIChatMessage, 'plugin' | 'pluginState' | 'role'>[],
  surfaceId: string,
): A2uiSurfaceRecord | undefined => {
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
