import { TypesEnum } from '@lobechat/types';
import { z } from 'zod';

/**
 * Memory category values
 */
export const MEMORY_CATEGORIES = [
  'work',
  'personal',
  'health',
  'finance',
  'education',
  'entertainment',
  'travel',
  'relationships',
  'hobbies',
  'goals',
] as const;

/**
 * Memory type values
 */
export const MEMORY_TYPES = [
  'preference',
  'fact',
  'context',
  'activity',
  'event',
  'location',
  'people',
  'topic',
  'technology',
  'other',
] as const;

/**
 * Memory type enum
 */
export const memoryTypeValues = Object.values(TypesEnum) as [TypesEnum, ...TypesEnum[]];
export const MemoryTypeSchema = z.nativeEnum(TypesEnum);

export type MemoryType = z.infer<typeof MemoryTypeSchema>;

type WithoutNullFields<T> = { [K in keyof T]?: Exclude<T[K], null> };

/** Drop null-valued keys, narrowing the nullable input shape to the optional output one. */
export const dropNullFields = <T extends Record<string, unknown>>(value: T) =>
  Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== null),
  ) as WithoutNullFields<T>;

/**
 * A partial-update patch object for the update*Memory tools. The model may send null (or omit
 * the key) for any field it leaves unchanged; nulls are dropped so services only see the keys
 * to write. A null or missing patch becomes an empty one.
 */
export const nullablePatchSchema = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .strict()
    .nullish()
    .transform((value) =>
      dropNullFields((value ?? {}) as Record<string, unknown> as z.output<z.ZodObject<T>>),
    );

/** Input of the remove*Memory tools for the context, preference and activity layers. */
export const RemoveMemoryActionSchema = z
  .object({
    id: z.string(),
    reason: z.string(),
  })
  .strict();

export type RemoveMemoryAction = z.infer<typeof RemoveMemoryActionSchema>;
