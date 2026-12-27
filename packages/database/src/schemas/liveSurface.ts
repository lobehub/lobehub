import type {
  LiveSurfaceRunError,
  LiveSurfaceRunLogs,
  LiveSurfaceRunStatus,
  LiveSurfaceRunTrigger,
  LiveSurfaceSandboxSpec,
} from '@lobechat/types';
import type { A2uiOperation, A2uiPresentation } from '@lobehub/a2ui';
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { idGenerator } from '../utils/idGenerator';
import { createdAt, timestamps, timestamptz } from './_helpers';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * Dynamic A2UI surface with immutable UI skeleton (`operations`) and contract (`outputSchema`),
 * refreshed on demand by a sandboxed script (`sandbox`).
 */
export const liveSurfaces = pgTable(
  'live_surfaces',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => idGenerator('liveSurfaces'))
      .notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    fallback: text('fallback').notNull().default(''),
    presentation: text('presentation').$type<A2uiPresentation>(),
    /** Immutable A2UI skeleton (`createSurface` + `updateComponents`, no inline `updateDataModel`). */
    operations: jsonb('operations').$type<A2uiOperation[]>().notNull(),
    /** Immutable JSON Schema constraining script output. */
    outputSchema: jsonb('output_schema').$type<Record<string, unknown>>().notNull(),
    /** Sandbox script + allowlist policy (mutable only on script repair). */
    sandbox: jsonb('sandbox').$type<LiveSurfaceSandboxSpec>().notNull(),
    latestOkRunId: text('latest_ok_run_id'),
    latestRunId: text('latest_run_id'),
    workId: text('work_id'),
    ...timestamps,
  },
  (t) => [
    index('live_surfaces_user_id_idx').on(t.userId),
    index('live_surfaces_workspace_id_idx')
      .on(t.workspaceId)
      .where(sql`${t.workspaceId} IS NOT NULL`),
    index('live_surfaces_updated_at_idx').on(t.updatedAt),
  ],
);

export type LiveSurfaceRow = typeof liveSurfaces.$inferSelect;
export type NewLiveSurfaceRow = typeof liveSurfaces.$inferInsert;

/**
 * Append-only execution snapshot history for a `live_surfaces` row.
 */
export const liveSurfaceRuns = pgTable(
  'live_surface_runs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => idGenerator('liveSurfaceRuns'))
      .notNull(),
    surfaceId: text('surface_id')
      .references(() => liveSurfaces.id, { onDelete: 'cascade' })
      .notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    trigger: text('trigger').$type<LiveSurfaceRunTrigger>().notNull(),
    status: text('status').$type<LiveSurfaceRunStatus>().notNull(),
    scriptHash: text('script_hash').notNull(),
    dataHash: text('data_hash'),
    dataModel: jsonb('data_model').$type<Record<string, unknown>>(),
    dataSourceRunId: text('data_source_run_id'),
    unchanged: boolean('unchanged').notNull().default(false),
    prevRunId: text('prev_run_id'),
    fallback: text('fallback'),
    durationMs: integer('duration_ms'),
    logs: jsonb('logs').$type<LiveSurfaceRunLogs>(),
    error: jsonb('error').$type<LiveSurfaceRunError>(),
    createdAt: createdAt(),
    finishedAt: timestamptz('finished_at'),
  },
  (t) => [
    index('live_surface_runs_surface_created_idx').on(t.surfaceId, t.createdAt),
    index('live_surface_runs_user_id_idx').on(t.userId),
  ],
);

export type LiveSurfaceRunRow = typeof liveSurfaceRuns.$inferSelect;
export type NewLiveSurfaceRunRow = typeof liveSurfaceRuns.$inferInsert;
