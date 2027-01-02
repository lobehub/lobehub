import { MEMORY_TYPES } from '@lobechat/types';
import type { JSONSchema7 } from 'json-schema';

export const timeIntentSelectorEnum = [
  'today',
  'yesterday',
  'currentWeek',
  'lastWeek',
  'lastWeekend',
  'lastWeekdays',
  'currentMonth',
  'lastMonth',
  'currentYear',
  'lastYear',
  'day',
  'month',
  'year',
  'relativeDay',
  'range',
] as const;

export const searchMemoryTimeIntentInnerSchema: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    anchor: {
      description: 'When nested as a relativeDay anchor, only "today" or "yesterday" is allowed.',
      enum: ['today', 'yesterday'],
      type: 'string',
    },
    date: { format: 'date-time', type: 'string' },
    end: { format: 'date-time', type: 'string' },
    month: { maximum: 12, minimum: 1, type: 'integer' },
    offsetDays: { type: 'integer' },
    selector: {
      enum: [...timeIntentSelectorEnum],
      type: 'string',
    },
    start: { format: 'date-time', type: 'string' },
    year: { maximum: 9999, minimum: 1970, type: 'integer' },
  },
  required: ['selector'],
  type: 'object',
};

export const searchMemoryTimeIntentSchema: JSONSchema7 = {
  additionalProperties: false,
  description:
    'Optional calendar-friendly time selector that the server always resolves into an exact createdAt timeRange. Prefer this for prompts like "December 2025", "last month", or "yesterday".',
  properties: {
    anchor: {
      anyOf: [
        {
          enum: ['today', 'yesterday'],
          type: 'string',
        },
        searchMemoryTimeIntentInnerSchema,
      ],
      description:
        'Anchor for relativeDay. Use the string "today"/"yesterday", or a non-recursive timeIntent object such as { "selector": "day", "date": "2025-12-15T00:00:00.000Z" }.',
    },
    date: { format: 'date-time', type: 'string' },
    end: { format: 'date-time', type: 'string' },
    month: { maximum: 12, minimum: 1, type: 'integer' },
    offsetDays: { type: 'integer' },
    selector: {
      enum: [...timeIntentSelectorEnum],
      type: 'string',
    },
    start: { format: 'date-time', type: 'string' },
    year: { maximum: 9999, minimum: 1970, type: 'integer' },
  },
  required: ['selector'],
  type: 'object',
};

export const nullableString = (description?: string): JSONSchema7 => ({
  ...(description ? { description } : {}),
  type: ['string', 'null'],
});

export const nullableStringArray = (description?: string): JSONSchema7 => ({
  ...(description ? { description } : {}),
  items: { type: 'string' },
  type: ['array', 'null'],
});

export const nullableScore = (description: string): JSONSchema7 => ({
  description,
  maximum: 1,
  minimum: 0,
  type: ['number', 'null'],
});

export const updateIdSchema = (layer: string): JSONSchema7 => ({
  description: `The ${layer} id returned by add${layer[0].toUpperCase()}${layer.slice(1)}Memory or shown as id="..." in searchUserMemory or listUserMemories results (not the base memoryId).`,
  type: 'string',
});

/** Base memory fields every update*Memory call may change; omit or null to keep. */
export const updateBaseProperties = (includeMemoryType: boolean): Record<string, JSONSchema7> => ({
  details: nullableString('Detailed information; omit or null to keep the stored value'),
  memoryCategory: nullableString('Memory category; omit or null to keep the stored value'),
  ...(includeMemoryType
    ? {
        memoryType: {
          description: `Memory type; omit or null to keep. Possible values: ${MEMORY_TYPES.join(' | ')}`,
          type: ['string', 'null'],
        } satisfies JSONSchema7,
      }
    : {}),
  summary: nullableString('Concise overview of this memory; omit or null to keep'),
  tags: nullableStringArray('Replaces the stored tags; omit or null to keep'),
  title: nullableString('Brief descriptive title; omit or null to keep'),
});

export const removeLayerParameters = (layer: string): JSONSchema7 => ({
  additionalProperties: false,
  properties: {
    id: {
      description: `The ${layer} id returned by add${layer[0].toUpperCase()}${layer.slice(1)}Memory or shown as id="..." in searchUserMemory or listUserMemories results (not the base memoryId).`,
      type: 'string',
    },
    reason: {
      description: `Concise explanation of why this ${layer} memory is being removed.`,
      type: 'string',
    },
  },
  required: ['id', 'reason'],
  type: 'object',
});

export const contextAssociationItems = (kind: 'object' | 'subject', types: readonly string[]) =>
  ({
    additionalProperties: false,
    properties: {
      extra: {
        description: `Additional metadata about the ${kind}, a valid JSON string if present`,
        type: ['string', 'null'],
      },
      name: { description: `Name of the associated ${kind}`, type: 'string' },
      type: { enum: [...types], type: 'string' },
    },
    required: ['extra', 'name', 'type'],
    type: 'object',
  }) satisfies JSONSchema7;

export const activityAssociationItems: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    extra: { type: ['string', 'null'] },
    name: { type: 'string' },
    type: { type: 'string' },
  },
  required: ['name'],
  type: 'object',
};
