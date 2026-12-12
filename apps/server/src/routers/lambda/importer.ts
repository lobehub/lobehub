import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withRbacPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DataImporterRepos } from '@/database/repositories/dataImporter';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { FileService } from '@/server/services/file';
import { FileUploadService } from '@/server/services/fileUpload';
import { type ImportPgDataStructure } from '@/types/export';
import { type ImporterEntryData, type ImportResultData } from '@/types/importer';

const importProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      dataImporterService: new DataImporterRepos(ctx.serverDB, ctx.userId, wsId),
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      fileUploadService: new FileUploadService(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

// Stopgap limits: the whole backup is read into memory, parsed and matched on the request's
// event loop, so a very large file or table can stall the server or exhaust its memory.
export const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_IMPORT_TABLE_ROWS = 50_000;

const assertImportRowLimit = (tables: object) => {
  for (const [table, rows] of Object.entries(tables)) {
    if (Array.isArray(rows) && rows.length > MAX_IMPORT_TABLE_ROWS) {
      throw new TRPCError({
        code: 'PAYLOAD_TOO_LARGE',
        message: `Table "${table}" has ${rows.length} rows, more than the ${MAX_IMPORT_TABLE_ROWS} that can be imported at once`,
      });
    }
  }
};

// Whole-workspace migration is reserved for the unique Owner.
const workspaceImportProcedure = importProcedure.use(withRbacPermission('workspace:delete:all'));

export const importerRouter = router({
  importByFile: workspaceImportProcedure
    .input(z.object({ pathname: z.string() }))
    .mutation(async ({ input, ctx }): Promise<ImportResultData> => {
      const upload = await ctx.fileUploadService.assertActiveOrLegacy(input.pathname);
      let data: ImporterEntryData | undefined;
      let fileSize: number | undefined;

      try {
        // Check the stored size before reading the whole file into memory
        fileSize = (await ctx.fileService.getFileMetadata(input.pathname)).contentLength;
        if (fileSize <= MAX_IMPORT_FILE_BYTES) {
          const dataStr = await ctx.fileService.getFileContent(input.pathname);
          data = JSON.parse(dataStr);
        }
      } catch {
        data = undefined;
      }

      if (!data) {
        if (upload) await ctx.fileUploadService.releaseBestEffort(input.pathname);
        if (fileSize !== undefined && fileSize > MAX_IMPORT_FILE_BYTES) {
          throw new TRPCError({
            code: 'PAYLOAD_TOO_LARGE',
            message: `Import file is ${fileSize} bytes, more than the ${MAX_IMPORT_FILE_BYTES} bytes limit`,
          });
        }
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Failed to read file at ${input.pathname}`,
        });
      }

      let result: ImportResultData;
      try {
        if ('schemaHash' in data) {
          assertImportRowLimit((data as unknown as ImportPgDataStructure).data ?? {});
          result = await ctx.dataImporterService.importPgData(
            data as unknown as ImportPgDataStructure,
          );
        } else {
          assertImportRowLimit(data);
          result = await ctx.dataImporterService.importData(data);
        }
      } catch (error) {
        if (upload) await ctx.fileUploadService.releaseBestEffort(input.pathname);
        throw error;
      }

      if (upload) await ctx.fileUploadService.releaseBestEffort(input.pathname);
      else await ctx.fileService.deleteFile(input.pathname);

      return result;
    }),

  importByPost: workspaceImportProcedure
    .input(
      z.object({
        data: z.object({
          messages: z.array(z.any()).optional(),
          sessionGroups: z.array(z.any()).optional(),
          sessions: z.array(z.any()).optional(),
          topics: z.array(z.any()).optional(),
          version: z.number(),
        }),
      }),
    )
    .mutation(async ({ input, ctx }): Promise<ImportResultData> => {
      assertImportRowLimit(input.data);
      return ctx.dataImporterService.importData(input.data);
    }),
  importPgByPost: workspaceImportProcedure
    .input(
      z.object({
        data: z.record(z.string(), z.array(z.any())),
        mode: z.enum(['pglite', 'postgres']),
        schemaHash: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }): Promise<ImportResultData> => {
      assertImportRowLimit(input.data);
      return ctx.dataImporterService.importPgData(input);
    }),
});
