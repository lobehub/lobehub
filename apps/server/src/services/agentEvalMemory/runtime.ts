import type { MemoryRuntimeService } from '@lobechat/builtin-tool-memory/executionRuntime';
import type { LobeChatDatabase } from '@lobechat/database';
import type {
  ActivityMemoryItemSchema,
  AddIdentityActionSchema,
  ContextMemoryItemSchema,
  PreferenceMemoryItemSchema,
  RemoveIdentityActionSchema,
  RemoveMemoryAction,
  UpdateActivityToolParsed,
  UpdateContextToolParsed,
  UpdateIdentityToolInputSchema,
  UpdatePreferenceToolParsed,
} from '@lobechat/memory-user-memory/schemas';
import type {
  AddActivityMemoryResult,
  AddContextMemoryResult,
  AddIdentityMemoryResult,
  AddPreferenceMemoryResult,
  AgentEvalMemoryItem,
  EvalMemoryReference,
  ListMemoriesParams,
  ListMemoriesResult,
  ListMemoryItem,
  QueryTaxonomyOptionsParams,
  QueryTaxonomyOptionsResult,
  RemoveActivityMemoryResult,
  RemoveContextMemoryResult,
  RemoveIdentityMemoryResult,
  RemovePreferenceMemoryResult,
  SearchMemoryParams,
  SearchMemoryResult,
  UpdateActivityMemoryResult,
  UpdateContextMemoryResult,
  UpdateIdentityMemoryResult,
  UpdatePreferenceMemoryResult,
} from '@lobechat/types';
import { LayersEnum } from '@lobechat/types';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';

import { normalizeUserMemorySearchQueries } from '@/database/models/userMemory';
import { agentEvalMemories } from '@/database/schemas';
import { getEvalAttemptId } from '@/server/services/agentEvalRun/utils';
import {
  type MemorySearchEffort,
  normalizeSearchMemoryParams,
  resolveMemorySearchTopK,
} from '@/server/services/memory/userMemory/searchParams';

import type { EvalMemoryEmbedder } from './embedding';
import { draftOf, type EvalMemoryDraft, semanticText } from './entries';
import { searchEvalMemory } from './search';
import { attemptWhere } from './where';

export { attemptWhere } from './where';

type Payload = Record<string, any>;

const asList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** The account's Memory reads an unknown effort as medium. */
const normalizeEffort = (value: unknown, fallback: MemorySearchEffort): MemorySearchEffort => {
  if (value === undefined || value === null) return fallback;
  return value === 'low' || value === 'medium' || value === 'high' ? value : 'medium';
};

/**
 * The Memory tool of an eval attempt. Same surface as the account's Memory
 * runtime, backed by the attempt's own rows: the fixture it was seeded with
 * plus what the Agent writes during the attempt. Search is the account's
 * hybrid search run over those rows (`searchEvalMemory`), with the queries
 * embedded by the account's embedding model and the effort's limits.
 */
export class EvalMemoryRuntimeService implements MemoryRuntimeService {
  constructor(
    private readonly options: {
      db: LobeChatDatabase;
      embed: EvalMemoryEmbedder;
      memoryEffort: MemorySearchEffort;
      reference: EvalMemoryReference;
      userId: string;
    },
  ) {}

  private get db() {
    return this.options.db;
  }

  private rows = (includeRemoved = false) =>
    this.db
      .select()
      .from(agentEvalMemories)
      .where(attemptWhere(this.options.userId, this.options.reference, { includeRemoved }))
      .orderBy(asc(agentEvalMemories.capturedAt), asc(agentEvalMemories.createdAt));

  private save = async (draft: EvalMemoryDraft) => {
    const { reference, userId } = this.options;
    const [embedding] = await this.options.embed([semanticText(draft)]);
    const [row] = await this.db
      .insert(agentEvalMemories)
      .values({
        ...draft,
        attemptId: getEvalAttemptId(reference),
        capturedAt: new Date(),
        embedding: embedding ?? null,
        runId: reference.runId,
        source: 'agent',
        threadId: reference.threadId ?? null,
        topicId: reference.topicId,
        userId,
      })
      .returning();
    return row;
  };

  private failure = (error: unknown) => ({
    message: `Failed to save memory: ${error instanceof Error ? error.message : String(error)}`,
    success: false as const,
  });

  searchMemory = async (params: SearchMemoryParams): Promise<SearchMemoryResult> => {
    const normalized = normalizeSearchMemoryParams(params);
    const queries = normalizeUserMemorySearchQueries(normalized.queries);
    const queryEmbeddings =
      queries.length > 0
        ? (await this.options.embed(queries)).filter((e): e is number[] => !!e)
        : [];
    const effort = normalizeEffort(normalized.effort, this.options.memoryEffort);
    return searchEvalMemory({
      db: this.db,
      params: { ...normalized, queries, topK: resolveMemorySearchTopK(effort, normalized) },
      queryEmbeddings,
      reference: this.options.reference,
      userId: this.options.userId,
    });
  };

  listMemories = async (params: ListMemoriesParams): Promise<ListMemoriesResult> => {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(Math.max(params.pageSize ?? 20, 1), 50);
    const order = params.order ?? 'desc';
    const q = params.q?.trim().toLowerCase();
    const categories = params.categories?.length ? new Set(params.categories) : undefined;
    const statuses = params.status?.length ? new Set(params.status) : undefined;
    const tags = params.tags?.length ? new Set(params.tags) : undefined;
    const types = params.types?.length ? new Set(params.types) : undefined;

    const toTimestamp = (value: unknown): number => {
      if (!value) return 0;
      const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
      return Number.isNaN(ms) ? 0 : ms;
    };

    const toNumber = (value: unknown): number =>
      typeof value === 'number' && !Number.isNaN(value) ? value : 0;

    const matches = (await this.rows()).filter((row) => {
      if (row.layer !== params.layer) return false;
      const p = (row.payload ?? {}) as Payload;

      if (categories && (!row.memoryCategory || !categories.has(row.memoryCategory))) return false;

      if (statuses) {
        const rowStatus = p.currentStatus ?? p.status;
        if (typeof rowStatus !== 'string' || !statuses.has(rowStatus)) return false;
      }

      if (types) {
        const rowType = p.type ?? row.memoryType;
        if (typeof rowType !== 'string' || !types.has(rowType)) return false;
      }

      if (tags) {
        const rowTags = [...asList(row.tags), ...asList(p.tags)];
        if (!rowTags.some((t) => tags.has(t))) return false;
      }

      if (q) {
        const haystack = [
          row.title,
          row.summary,
          row.details,
          p.title,
          p.description,
          p.narrative,
          p.notes,
          p.feedback,
          p.conclusionDirectives,
          p.role,
          p.currentStatus,
        ]
          .filter((v): v is string => typeof v === 'string')
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    const sortKey = (row: AgentEvalMemoryItem): number => {
      const p = (row.payload ?? {}) as Payload;
      switch (params.sort) {
        case 'scoreImpact': {
          return toNumber(p.scoreImpact);
        }
        case 'scoreUrgency': {
          return toNumber(p.scoreUrgency);
        }
        case 'scorePriority': {
          return toNumber(p.scorePriority);
        }
        case 'startsAt': {
          return toTimestamp(p.startsAt);
        }
        default: {
          return toTimestamp(row.capturedAt ?? row.createdAt);
        }
      }
    };

    const dir = order === 'asc' ? 1 : -1;
    matches.sort((a, b) => {
      const diff = (sortKey(a) - sortKey(b)) * dir;
      if (diff !== 0) return diff;
      const updatedDiff = (toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt)) * dir;
      if (updatedDiff !== 0) return updatedDiff;
      return (toTimestamp(a.createdAt) - toTimestamp(b.createdAt)) * dir;
    });

    const total = matches.length;
    const offset = (page - 1) * pageSize;
    const slice = matches.slice(offset, offset + pageSize);

    const items: ListMemoryItem[] = slice.map((row) => {
      const p = (row.payload ?? {}) as Payload;
      const rowTags = asList(p.tags).length > 0 ? asList(p.tags) : asList(row.tags);
      const base = {
        capturedAt: row.capturedAt ?? row.createdAt,
        id: row.id,
        memoryCategory: row.memoryCategory,
        memoryType: row.memoryType,
        tags: rowTags.length > 0 ? rowTags : null,
        title: (typeof p.title === 'string' && p.title) || row.title,
        type: (typeof p.type === 'string' ? p.type : null) ?? row.memoryType,
      };
      switch (params.layer) {
        case LayersEnum.Context: {
          return {
            ...base,
            content: typeof p.description === 'string' ? p.description : null,
            scoreImpact: typeof p.scoreImpact === 'number' ? p.scoreImpact : null,
            scoreUrgency: typeof p.scoreUrgency === 'number' ? p.scoreUrgency : null,
            status: typeof p.currentStatus === 'string' ? p.currentStatus : null,
          };
        }
        case LayersEnum.Activity: {
          return {
            ...base,
            content: typeof p.narrative === 'string' ? p.narrative : null,
            endsAt: p.endsAt ?? null,
            feedback: typeof p.feedback === 'string' ? p.feedback : null,
            notes: typeof p.notes === 'string' ? p.notes : null,
            startsAt: p.startsAt ?? null,
            status: typeof p.status === 'string' ? p.status : null,
            timezone: typeof p.timezone === 'string' ? p.timezone : null,
          };
        }
        case LayersEnum.Identity: {
          return {
            ...base,
            content: typeof p.description === 'string' ? p.description : null,
            relationship: typeof p.relationship === 'string' ? p.relationship : null,
            role: typeof p.role === 'string' ? p.role : null,
          };
        }
        case LayersEnum.Preference: {
          return {
            ...base,
            content: typeof p.conclusionDirectives === 'string' ? p.conclusionDirectives : null,
            scorePriority: typeof p.scorePriority === 'number' ? p.scorePriority : null,
          };
        }
      }
    });

    return {
      hasMore: page * pageSize < total,
      items,
      layer: params.layer,
      page,
      pageSize,
      total,
    };
  };

  queryTaxonomyOptions = async (
    params: QueryTaxonomyOptionsParams,
  ): Promise<QueryTaxonomyOptionsResult> => {
    const limit = params.limit ?? 20;
    const q = params.q?.toLowerCase();
    const wantedLayers = params.layers?.length ? new Set(params.layers.map(String)) : undefined;
    const include = new Set(params.include ?? []);
    const rows = (await this.rows()).filter(
      (row) =>
        row.layer !== 'persona' &&
        (!wantedLayers || wantedLayers.has(row.layer)) &&
        (!params.timeRange?.start || row.capturedAt >= params.timeRange.start) &&
        (!params.timeRange?.end || row.capturedAt <= params.timeRange.end),
    );
    const facet = (
      name: NonNullable<QueryTaxonomyOptionsParams['include']>[number],
      pick: (row: AgentEvalMemoryItem) => unknown[],
    ) => {
      if (include.size > 0 && !include.has(name)) return { hasMore: false, items: [] };
      const counts = new Map<string, { count: number; layers: Set<string> }>();
      for (const row of rows) {
        for (const value of pick(row)) {
          if (typeof value !== 'string' || !value || (q && !value.toLowerCase().includes(q)))
            continue;
          const entry = counts.get(value) ?? { count: 0, layers: new Set() };
          entry.count += 1;
          entry.layers.add(row.layer);
          counts.set(value, entry);
        }
      }
      const items = [...counts.entries()]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .map(([value, entry]) => ({
          count: entry.count,
          layers: [...entry.layers] as QueryTaxonomyOptionsResult['types'][number]['layers'],
          value,
        }));
      return { hasMore: items.length > limit, items: items.slice(0, limit) };
    };
    const payload = (row: AgentEvalMemoryItem) => row.payload as Payload;
    const categories = facet('categories', (row) => [row.memoryCategory]);
    const labels = facet('labels', (row) => [
      ...asList(payload(row).extractedLabels),
      ...asList(payload(row).labels),
    ]);
    const relationships = facet('relationships', (row) => [payload(row).relationship]);
    const roles = facet('roles', (row) => [payload(row).role]);
    const statuses = facet('statuses', (row) => [
      payload(row).currentStatus ?? payload(row).status,
    ]);
    const tags = facet('tags', (row) => asList(row.tags));
    const types = facet('types', (row) => [row.memoryType ?? payload(row).type]);
    return {
      categories: categories.items,
      hasMore: {
        categories: categories.hasMore,
        labels: labels.hasMore,
        relationships: relationships.hasMore,
        roles: roles.hasMore,
        statuses: statuses.hasMore,
        tags: tags.hasMore,
        types: types.hasMore,
      },
      labels: labels.items,
      relationships: relationships.items,
      roles: roles.items,
      statuses: statuses.items,
      tags: tags.items,
      types: types.items,
    };
  };

  addContextMemory = async (
    input: z.infer<typeof ContextMemoryItemSchema>,
  ): Promise<AddContextMemoryResult> => {
    try {
      const row = await this.save(draftOf('context', input, 'withContext'));
      return {
        contextId: row.id,
        memoryId: row.id,
        message: 'Memory saved successfully',
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  addActivityMemory = async (
    input: z.infer<typeof ActivityMemoryItemSchema>,
  ): Promise<AddActivityMemoryResult> => {
    try {
      const row = await this.save(draftOf('activity', input, 'withActivity'));
      return {
        activityId: row.id,
        memoryId: row.id,
        message: 'Memory saved successfully',
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  addPreferenceMemory = async (
    input: z.infer<typeof PreferenceMemoryItemSchema>,
  ): Promise<AddPreferenceMemoryResult> => {
    try {
      const row = await this.save(draftOf('preference', input, 'withPreference'));
      return {
        memoryId: row.id,
        message: 'Memory saved successfully',
        preferenceId: row.id,
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  addIdentityMemory = async (
    input: z.infer<typeof AddIdentityActionSchema>,
  ): Promise<AddIdentityMemoryResult> => {
    try {
      const row = await this.save(draftOf('identity', input, 'withIdentity'));
      return {
        identityId: row.id,
        memoryId: row.id,
        message: 'Memory saved successfully',
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  private layerRow = async (
    id: string,
    layer: 'activity' | 'context' | 'identity' | 'preference',
  ) => {
    const [row] = await this.db
      .select()
      .from(agentEvalMemories)
      .where(
        and(
          attemptWhere(this.options.userId, this.options.reference),
          eq(agentEvalMemories.id, id),
          eq(agentEvalMemories.layer, layer),
        ),
      )
      .limit(1);
    return row;
  };

  private identity = (id: string) => this.layerRow(id, 'identity');

  updateIdentityMemory = async (
    input: z.output<typeof UpdateIdentityToolInputSchema>,
  ): Promise<UpdateIdentityMemoryResult> => {
    try {
      const row = await this.identity(input.id);
      if (!row) return { message: `Identity memory ${input.id} not found`, success: false };
      const set = (input.set ?? {}) as Payload;
      const replace = String(input.mergeStrategy).toLowerCase() === 'replace';
      const payload = replace
        ? ((set.withIdentity ?? {}) as Record<string, unknown>)
        : { ...row.payload, ...set.withIdentity };
      const next: EvalMemoryDraft = {
        details: set.details ?? (replace ? null : row.details),
        layer: 'identity',
        memoryCategory: set.memoryCategory ?? (replace ? null : row.memoryCategory),
        memoryType: set.memoryType ?? (replace ? null : row.memoryType),
        payload,
        summary: set.summary ?? (replace ? null : row.summary),
        tags: Array.isArray(set.tags) ? set.tags : replace ? null : row.tags,
        title: set.title ?? (replace ? null : row.title),
      };
      const [embedding] = await this.options.embed([semanticText(next)]);
      await this.db
        .update(agentEvalMemories)
        .set({ ...next, embedding: embedding ?? row.embedding, updatedAt: new Date() })
        .where(eq(agentEvalMemories.id, row.id));
      return { identityId: row.id, message: 'Identity memory updated', success: true };
    } catch (error) {
      return this.failure(error);
    }
  };

  removeIdentityMemory = async (
    input: z.infer<typeof RemoveIdentityActionSchema>,
  ): Promise<RemoveIdentityMemoryResult> => {
    try {
      const row = await this.identity(input.id);
      if (!row) return { message: `Identity memory ${input.id} not found`, success: false };
      await this.db
        .update(agentEvalMemories)
        .set({ removedReason: input.reason || 'removed', updatedAt: new Date() })
        .where(eq(agentEvalMemories.id, row.id));
      return {
        identityId: row.id,
        message: 'Identity memory removed',
        reason: input.reason,
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  /** Partial update of a context / preference / activity entry: sent fields win, the rest stay. */
  private updateLayer = async (
    layer: 'activity' | 'context' | 'preference',
    payloadKey: string,
    input: { id: string; set: Payload },
  ) => {
    const row = await this.layerRow(input.id, layer);
    if (!row) return false;
    const { [payloadKey]: patch, ...set } = input.set;
    const next: EvalMemoryDraft = {
      details: set.details ?? row.details,
      layer,
      memoryCategory: set.memoryCategory ?? row.memoryCategory,
      memoryType: set.memoryType ?? row.memoryType,
      payload: { ...row.payload, ...patch },
      summary: set.summary ?? row.summary,
      tags: Array.isArray(set.tags) ? set.tags : row.tags,
      title: set.title ?? row.title,
    };
    const [embedding] = await this.options.embed([semanticText(next)]);
    await this.db
      .update(agentEvalMemories)
      .set({ ...next, embedding: embedding ?? row.embedding, updatedAt: new Date() })
      .where(eq(agentEvalMemories.id, row.id));
    return true;
  };

  private removeLayer = async (
    layer: 'activity' | 'context' | 'preference',
    input: RemoveMemoryAction,
  ) => {
    const row = await this.layerRow(input.id, layer);
    if (!row) return false;
    await this.db
      .update(agentEvalMemories)
      .set({ removedReason: input.reason || 'removed', updatedAt: new Date() })
      .where(eq(agentEvalMemories.id, row.id));
    return true;
  };

  updateContextMemory = async (
    input: UpdateContextToolParsed,
  ): Promise<UpdateContextMemoryResult> => {
    try {
      if (!(await this.updateLayer('context', 'withContext', input)))
        return { message: `Context memory ${input.id} not found`, success: false };
      return { contextId: input.id, message: 'Context memory updated', success: true };
    } catch (error) {
      return this.failure(error);
    }
  };

  removeContextMemory = async (input: RemoveMemoryAction): Promise<RemoveContextMemoryResult> => {
    try {
      if (!(await this.removeLayer('context', input)))
        return { message: `Context memory ${input.id} not found`, success: false };
      return {
        contextId: input.id,
        message: 'Context memory removed',
        reason: input.reason,
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  updatePreferenceMemory = async (
    input: UpdatePreferenceToolParsed,
  ): Promise<UpdatePreferenceMemoryResult> => {
    try {
      if (!(await this.updateLayer('preference', 'withPreference', input)))
        return { message: `Preference memory ${input.id} not found`, success: false };
      return { message: 'Preference memory updated', preferenceId: input.id, success: true };
    } catch (error) {
      return this.failure(error);
    }
  };

  removePreferenceMemory = async (
    input: RemoveMemoryAction,
  ): Promise<RemovePreferenceMemoryResult> => {
    try {
      if (!(await this.removeLayer('preference', input)))
        return { message: `Preference memory ${input.id} not found`, success: false };
      return {
        message: 'Preference memory removed',
        preferenceId: input.id,
        reason: input.reason,
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };

  updateActivityMemory = async (
    input: UpdateActivityToolParsed,
  ): Promise<UpdateActivityMemoryResult> => {
    try {
      if (!(await this.updateLayer('activity', 'withActivity', input)))
        return { message: `Activity memory ${input.id} not found`, success: false };
      return { activityId: input.id, message: 'Activity memory updated', success: true };
    } catch (error) {
      return this.failure(error);
    }
  };

  removeActivityMemory = async (input: RemoveMemoryAction): Promise<RemoveActivityMemoryResult> => {
    try {
      if (!(await this.removeLayer('activity', input)))
        return { message: `Activity memory ${input.id} not found`, success: false };
      return {
        activityId: input.id,
        message: 'Activity memory removed',
        reason: input.reason,
        success: true,
      };
    } catch (error) {
      return this.failure(error);
    }
  };
}
