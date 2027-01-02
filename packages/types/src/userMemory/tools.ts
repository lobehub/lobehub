import { z } from 'zod';

import type { StrictOnly } from '../zodStrict';
import type {
  UserMemoryActivity,
  UserMemoryContext,
  UserMemoryIdentity,
  UserMemoryPreference,
} from './rows';
import { LayersEnum } from './shared';

const stringArrayFieldSchema = z.preprocess(
  (value) => (typeof value === 'string' ? [value] : value),
  z.array(z.string().trim().min(1)),
);

const enumArrayFieldSchema = <TSchema extends z.ZodType>(schema: TSchema) =>
  z.preprocess((value) => (typeof value === 'string' ? [value] : value), z.array(schema));

const searchMemoryTimeFieldSchema = z.enum([
  'capturedAt',
  'createdAt',
  'endsAt',
  'episodicDate',
  'startsAt',
  'updatedAt',
]);

const searchMemoryLayerLimitSchema = z.object({
  activities: z.number().int().min(0).optional(),
  contexts: z.number().int().min(0).optional(),
  identities: z.number().int().min(0).optional(),
  preferences: z.number().int().min(0).optional(),
});

const searchMemoryTimeRangeSchema = z.object({
  end: z.coerce.date().optional(),
  field: searchMemoryTimeFieldSchema.optional(),
  start: z.coerce.date().optional(),
});

const searchMemoryPresetTimeSelectorSchema = z.enum([
  'currentMonth',
  'currentWeek',
  'currentYear',
  'lastMonth',
  'lastWeek',
  'lastWeekdays',
  'lastWeekend',
  'lastYear',
  'today',
  'yesterday',
]);

type SearchMemoryPresetTimeSelector = z.infer<typeof searchMemoryPresetTimeSelectorSchema>;

export type SearchMemoryTimeIntent =
  | { selector: SearchMemoryPresetTimeSelector }
  | { date: Date; selector: 'day' }
  | { month: number; selector: 'month'; year: number }
  | {
      anchor: 'today' | 'yesterday' | SearchMemoryTimeIntent;
      offsetDays: number;
      selector: 'relativeDay';
    }
  | { end?: Date; selector: 'range'; start?: Date }
  | { selector: 'year'; year: number };

const searchMemoryDayIntentSchema = z.object({
  date: z.coerce.date(),
  selector: z.literal('day'),
});

const searchMemoryMonthIntentSchema = z.object({
  month: z.number().int().min(1).max(12),
  selector: z.literal('month'),
  year: z.number().int().min(1970).max(9999),
});

const searchMemoryRangeIntentSchema = z
  .object({
    end: z.coerce.date().optional(),
    selector: z.literal('range'),
    start: z.coerce.date().optional(),
  })
  .refine((value) => Boolean(value.start || value.end), {
    message: 'range selector requires start or end',
    path: ['start'],
  });

const searchMemoryYearIntentSchema = z.object({
  selector: z.literal('year'),
  year: z.number().int().min(1970).max(9999),
});

const searchMemoryLegacyRelativeDayAnchorSchema = z.enum(['today', 'yesterday']);

const searchMemoryTimeIntentSchema: z.ZodType<StrictOnly<SearchMemoryTimeIntent>> = z.lazy(() =>
  z.union([
    z.object({
      selector: searchMemoryPresetTimeSelectorSchema,
    }),
    searchMemoryDayIntentSchema,
    searchMemoryMonthIntentSchema,
    z.object({
      anchor: z.union([searchMemoryLegacyRelativeDayAnchorSchema, searchMemoryTimeIntentSchema]),
      offsetDays: z.number().int(),
      selector: z.literal('relativeDay'),
    }),
    searchMemoryRangeIntentSchema,
    searchMemoryYearIntentSchema,
  ]),
);

export const searchMemorySchema = z.object({
  categories: stringArrayFieldSchema.optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  labels: stringArrayFieldSchema.optional(),
  layers: enumArrayFieldSchema(z.nativeEnum(LayersEnum)).optional(),
  queries: stringArrayFieldSchema.optional(),
  relationships: stringArrayFieldSchema.optional(),
  status: stringArrayFieldSchema.optional(),
  tags: stringArrayFieldSchema.optional(),
  timeIntent: searchMemoryTimeIntentSchema.optional(),
  timeRange: searchMemoryTimeRangeSchema.optional(),
  topK: searchMemoryLayerLimitSchema.optional(),
  types: stringArrayFieldSchema.optional(),
});

const taxonomyIncludeSchema = z.enum([
  'categories',
  'labels',
  'relationships',
  'roles',
  'statuses',
  'tags',
  'types',
]);

export const queryTaxonomyOptionsSchema = z.object({
  include: enumArrayFieldSchema(taxonomyIncludeSchema).optional(),
  layers: z.array(z.nativeEnum(LayersEnum)).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  q: z.string().trim().optional(),
  timeRange: searchMemoryTimeRangeSchema.optional(),
});

export const listMemoriesLayerSchema = z.enum([
  LayersEnum.Activity,
  LayersEnum.Context,
  LayersEnum.Identity,
  LayersEnum.Preference,
]);

export type ListMemoryLayer = z.infer<typeof listMemoriesLayerSchema>;

export const listMemoriesSortSchema = z.enum([
  'capturedAt',
  'scoreImpact',
  'scorePriority',
  'scoreUrgency',
  'startsAt',
]);

export const listMemoriesSchema = z.object({
  categories: stringArrayFieldSchema.optional(),
  layer: listMemoriesLayerSchema,
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
  q: z.string().trim().optional(),
  sort: listMemoriesSortSchema.optional(),
  status: stringArrayFieldSchema.optional(),
  tags: stringArrayFieldSchema.optional(),
  types: stringArrayFieldSchema.optional(),
});

export type ListMemoriesParams = z.infer<typeof listMemoriesSchema>;
export type SearchMemoryParams = z.infer<typeof searchMemorySchema>;
export type QueryTaxonomyOptionsParams = z.infer<typeof queryTaxonomyOptionsSchema>;

type ActivitySearchMemoryItem = Omit<
  UserMemoryActivity,
  'feedbackVector' | 'narrativeVector' | 'userId'
>;
type ContextSearchMemoryItem = Omit<
  UserMemoryContext,
  'descriptionVector' | 'titleVector' | 'userId'
>;
type IdentitySearchMemoryItem = Omit<UserMemoryIdentity, 'descriptionVector' | 'userId'>;
type PreferenceSearchMemoryItem = Omit<
  UserMemoryPreference,
  'conclusionDirectivesVector' | 'userId'
>;

export interface SearchMemoryLayerMeta {
  hasMore: boolean;
  returned: number;
  total: number;
}

export interface SearchMemoryRecommendationScore {
  categoryAffinity: number;
  clusterBoost: number;
  final: number;
  fuzzy: number;
  keyword: number;
  semantic: number;
  tagAffinity: number;
  temporal: number;
}

export interface SearchMemoryRankingMeta {
  activities?: Record<string, SearchMemoryRecommendationScore>;
  contexts?: Record<string, SearchMemoryRecommendationScore>;
  identities?: Record<string, SearchMemoryRecommendationScore>;
  preferences?: Record<string, SearchMemoryRecommendationScore>;
}

export interface SearchMemoryResultMeta {
  appliedFilters: Omit<SearchMemoryParams, 'effort' | 'topK'>;
  appliedQueries: string[];
  layers: {
    activities: SearchMemoryLayerMeta;
    contexts: SearchMemoryLayerMeta;
    identities: SearchMemoryLayerMeta;
    preferences: SearchMemoryLayerMeta;
  };
  ranking?: SearchMemoryRankingMeta;
}

export interface SearchMemoryResult {
  activities: ActivitySearchMemoryItem[];
  contexts: ContextSearchMemoryItem[];
  identities?: IdentitySearchMemoryItem[];
  meta?: SearchMemoryResultMeta;
  preferences: PreferenceSearchMemoryItem[];
}

export interface ListMemoryItem {
  capturedAt?: Date | string | null;
  content?: string | null;
  endsAt?: Date | string | null;
  feedback?: string | null;
  id: string;
  memoryCategory?: string | null;
  memoryType?: string | null;
  notes?: string | null;
  relationship?: string | null;
  role?: string | null;
  scoreImpact?: number | null;
  scorePriority?: number | null;
  scoreUrgency?: number | null;
  startsAt?: Date | string | null;
  status?: string | null;
  tags?: string[] | null;
  timezone?: string | null;
  title?: string | null;
  type?: string | null;
}

export interface ListMemoriesResult {
  hasMore: boolean;
  items: ListMemoryItem[];
  layer: ListMemoryLayer;
  page: number;
  pageSize: number;
  total: number;
}

export interface TaxonomyOptionItem {
  count: number;
  layers?: LayersEnum[];
  value: string;
}

export interface QueryTaxonomyOptionsResult {
  categories: TaxonomyOptionItem[];
  hasMore: Partial<Record<z.infer<typeof taxonomyIncludeSchema>, boolean>>;
  labels: TaxonomyOptionItem[];
  relationships: TaxonomyOptionItem[];
  roles: TaxonomyOptionItem[];
  statuses: TaxonomyOptionItem[];
  tags: TaxonomyOptionItem[];
  types: TaxonomyOptionItem[];
}

interface MemoryToolBaseResult {
  message: string;
  success: boolean;
}

export interface AddContextMemoryResult extends MemoryToolBaseResult {
  contextId?: string;
  memoryId?: string;
}

export interface AddActivityMemoryResult extends MemoryToolBaseResult {
  activityId?: string;
  memoryId?: string;
}

export interface AddIdentityMemoryResult extends MemoryToolBaseResult {
  identityId?: string;
  memoryId?: string;
}

export interface AddPreferenceMemoryResult extends MemoryToolBaseResult {
  memoryId?: string;
  preferenceId?: string;
}

export interface RemoveIdentityMemoryResult extends MemoryToolBaseResult {
  identityId?: string;
  reason?: string;
}

export interface UpdateIdentityMemoryResult extends MemoryToolBaseResult {
  identityId?: string;
}

export interface UpdateContextMemoryResult extends MemoryToolBaseResult {
  contextId?: string;
}

export interface RemoveContextMemoryResult extends MemoryToolBaseResult {
  contextId?: string;
  reason?: string;
}

export interface UpdatePreferenceMemoryResult extends MemoryToolBaseResult {
  preferenceId?: string;
}

export interface RemovePreferenceMemoryResult extends MemoryToolBaseResult {
  preferenceId?: string;
  reason?: string;
}

export interface UpdateActivityMemoryResult extends MemoryToolBaseResult {
  activityId?: string;
}

export interface RemoveActivityMemoryResult extends MemoryToolBaseResult {
  activityId?: string;
  reason?: string;
}

export type RetrieveMemoryParams = SearchMemoryParams;
export type RetrieveMemoryResult = SearchMemoryResult;
