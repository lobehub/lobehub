import { z } from 'zod';

// ==================== Exports ====================

export const EXPORT_FORMATS = ['json', 'pdf'] as const;

export const ExportFormatSchema = z
  .enum(EXPORT_FORMATS)
  .describe(
    '`json` — the whole account (or, with `X-Workspace-Id`, workspace) as a re-importable dump; `pdf` — the given Markdown rendered as a PDF.',
  );

export const CreateExportRequestSchema = z.discriminatedUnion('format', [
  z.object({ format: z.literal('json') }),
  z.object({
    content: z.string().min(1).describe('Markdown to render, e.g. a topic transcript'),
    format: z.literal('pdf'),
    title: z.string().max(200).optional().describe('Heading of the first page and the file name'),
  }),
]);

export type CreateExportRequest = z.infer<typeof CreateExportRequestSchema>;

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export const ExportIdParamSchema = z.object({
  id: z
    .string()
    .refine((id) => /^exp_[\w-]{8,64}$/.test(id) || UUID_PATTERN.test(id), 'Invalid export id')
    .describe('Export id returned by `POST /exports`'),
});

/** A `json` export is a background task and its id is the task's UUID. */
export const isBackgroundExportId = (id: string) => UUID_PATTERN.test(id);

export type ExportIdParam = z.infer<typeof ExportIdParamSchema>;

export const ExportSchema = z.object({
  downloadUrl: z
    .string()
    .nullable()
    .describe(
      'Signed URL that downloads the file, once `completed`. Fetch the export again for a fresh one.',
    ),
  expiresAt: z
    .string()
    .nullable()
    .describe('When `downloadUrl` stops working (ISO 8601); `null` until `completed`'),
  filename: z.string().nullable().describe('Suggested file name; `null` until `completed`'),
  format: ExportFormatSchema,
  id: z.string().describe('Export id, bound to the caller and the workspace it was made in'),
  size: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe('File size in bytes; `null` until `completed`'),
  status: z
    .enum(['processing', 'completed', 'failed'])
    .describe(
      '`pdf` exports are `completed` at once. A `json` export is built in the background: poll `GET /exports/{id}` while it is `processing`; `failed` means it did not finish and a new one can be started.',
    ),
});

export type ExportResult = z.infer<typeof ExportSchema>;

// ==================== Imports ====================

const RowSchema = z
  .record(z.string(), z.unknown())
  .describe('One database row as it appears in a `json` export');

const LegacyRowsSchema = z.array(RowSchema).optional();

export const CreateImportRequestSchema = z.discriminatedUnion('source', [
  z.object({
    data: z
      .record(z.string(), z.array(RowSchema))
      .describe('Table name → rows: the `data` field of a `json` export'),
    mode: z
      .enum(['pglite', 'postgres'])
      .default('postgres')
      .describe('Database the dump came from'),
    schemaHash: z.string().min(1).describe('The `schemaHash` field of a `json` export'),
    source: z.literal('export'),
  }),
  z.object({
    data: z.object({
      messages: LegacyRowsSchema,
      sessionGroups: LegacyRowsSchema,
      sessions: LegacyRowsSchema,
      topics: LegacyRowsSchema,
      version: z.number().int(),
    }),
    source: z.literal('legacy'),
  }),
  z.object({
    fileId: z
      .string()
      .min(1)
      .describe('An uploaded file of yours holding a `json` export (or a legacy config)'),
    source: z.literal('file'),
  }),
]);

export type CreateImportRequest = z.infer<typeof CreateImportRequestSchema>;

export const ImportTableResultSchema = z.object({
  added: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  skips: z.number().int().nonnegative().describe('Rows that already existed and were kept'),
  updated: z.number().int().nonnegative().optional(),
});

export const ImportResultSchema = z.object({
  results: z
    .record(z.string(), ImportTableResultSchema)
    .describe('Per table (or legacy collection): how many rows were added, skipped or failed'),
});

export type ImportResult = z.infer<typeof ImportResultSchema>;
