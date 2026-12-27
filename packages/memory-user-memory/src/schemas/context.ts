import {
  ContextStatusEnum,
  UserMemoryContextObjectType,
  UserMemoryContextSubjectType,
} from '@lobechat/types';
import { z } from 'zod';

import { dropNullFields, MemoryTypeSchema, nullablePatchSchema } from './common';

export const AssociatedObjectSchema = z.object({
  extra: z
    .string()
    .nullable()
    .describe(
      'Additional metadata about the object, should always be a valid JSON string if present',
    ),
  name: z.string().describe('Name of the associated object'),
  type: z
    .nativeEnum(UserMemoryContextObjectType)
    .describe('Type/category of the associated object'),
});

export const AssociatedSubjectSchema = z.object({
  extra: z
    .string()
    .nullable()
    .describe(
      'Additional metadata about the subject, should always be a valid JSON string if present',
    ),
  name: z.string().describe('Name of the associated subject'),
  type: z
    .nativeEnum(UserMemoryContextSubjectType)
    .describe('Type/category of the associated subject'),
});

/**
 * Context-specific fields
 */
export const WithContextSchema = z.object({
  associatedObjects: z
    .array(AssociatedObjectSchema)
    .describe(
      'Array of objects describing involved roles, entities, or resources, [] empty if none',
    ),
  associatedSubjects: z
    .array(AssociatedSubjectSchema)
    .describe(
      'Array of JSON objects describing involved subjects or participants, [] empty if none',
    ),
  currentStatus: z
    .nativeEnum(ContextStatusEnum)
    .describe(
      "High level status markers (must be one of 'planned', 'ongoing', 'completed', 'aborted', 'on_hold', 'cancelled')",
    ),
  description: z
    .string()
    .describe('Rich narrative describing the situation, timeline, or environment'),
  labels: z.array(z.string()).describe('Model generated tags that summarize the context themes'),
  scoreImpact: z
    .number()
    .min(0)
    .max(1)
    .describe('Numeric score (0-1 (0% to 100%)) describing importance'),
  scoreUrgency: z
    .number()
    .min(0)
    .max(1)
    .describe('Numeric score (0-1 (0% to 100%)) describing urgency'),
  title: z.string().describe('Required synthesized context headline'),
  type: z
    .string()
    .describe("High level context archetype (e.g., 'project', 'relationship', 'goal')"),
});

/**
 * Single context memory item
 */
export const ContextMemoryItemSchema = z.object({
  details: z.string().describe('Detailed information; use an empty string when none is needed'),
  memoryCategory: z.string().describe('Memory category'),
  memoryType: MemoryTypeSchema.describe('Memory type'),
  sourceIds: z
    .array(z.string())
    .nullable()
    .default(() => [])
    .describe('Stable source message ids that support this memory'),
  summary: z.string().describe('Concise overview of this specific memory'),
  tags: z.array(z.string()).describe('User defined tags that summarize the context facets'),
  title: z.string().describe('Brief descriptive title'),
  withContext: WithContextSchema,
});

/**
 * Context memory extraction result
 */
export const ContextMemorySchema = z.object({
  memories: z
    .array(ContextMemoryItemSchema)
    .describe(
      'Array of extracted context memory items, could be empty if decided no relevant context to extract',
    ),
});

/**
 * Input of the updateContextMemory tool: the context id (as returned by addContextMemory and
 * searchUserMemory) plus the fields to change. Null or omitted fields keep their stored values.
 */
export const UpdateContextToolInputSchema = z
  .object({
    id: z.string(),
    set: z
      .object({
        details: z.string().nullish(),
        memoryCategory: z.string().nullish(),
        memoryType: MemoryTypeSchema.nullish(),
        summary: z.string().nullish(),
        tags: z.array(z.string()).nullish(),
        title: z.string().nullish(),
        withContext: nullablePatchSchema({
          associatedObjects: z.array(AssociatedObjectSchema).nullish(),
          associatedSubjects: z.array(AssociatedSubjectSchema).nullish(),
          currentStatus: z.nativeEnum(ContextStatusEnum).nullish(),
          description: z.string().nullish(),
          scoreImpact: z.number().min(0).max(1).nullish(),
          scoreUrgency: z.number().min(0).max(1).nullish(),
          title: z.string().nullish(),
          type: z.string().nullish(),
        }),
      })
      .strict()
      .transform(({ withContext, ...rest }) => ({ ...dropNullFields(rest), withContext })),
  })
  .strict();

export type WithContext = z.infer<typeof WithContextSchema>;
export type ContextMemoryItem = z.infer<typeof ContextMemoryItemSchema>;
export type ContextMemory = z.infer<typeof ContextMemorySchema>;
/** Raw tool arguments as the model sends them; nullable fields mean "leave unchanged". */
export type UpdateContextToolInput = z.input<typeof UpdateContextToolInputSchema>;
/** Parsed tool arguments with null fields dropped. */
export type UpdateContextToolParsed = z.output<typeof UpdateContextToolInputSchema>;
