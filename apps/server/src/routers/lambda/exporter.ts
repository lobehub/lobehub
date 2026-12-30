import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withRbacPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { MessageModel } from '@/database/models/message';
import { SessionModel } from '@/database/models/session';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { markSilentTRPCErrorLog } from '@/libs/trpc/utils/errorLogger';
import { DataExportService } from '@/server/services/dataExport';
import { startDataExport } from '@/server/services/dataExport/start';
import { generatePdfFromMarkdown, PdfExportTimeoutError } from '@/server/services/pdfExport';

const exportProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;
  const messageModel = new MessageModel(ctx.serverDB, ctx.userId, wsId);
  const sessionModel = new SessionModel(ctx.serverDB, ctx.userId, wsId);

  return opts.next({
    ctx: { messageModel, sessionModel },
  });
});
// Whole-workspace export is reserved for the unique Owner.
const workspaceExportProcedure = exportProcedure.use(withRbacPermission('workspace:delete:all'));

export const SYNC_EXPORT_RETIRED_MESSAGE =
  'This version of the app can no longer export data. Update the app, or export from Settings > Data in the web app.';

export const exporterRouter = router({
  /** Download link for a finished background export; the link expires after a few minutes. */
  getExportDownloadUrl: workspaceExportProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) =>
      new DataExportService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).getDownloadUrl(
        input.id,
      ),
    ),

  getLatestExport: workspaceExportProcedure.query(async ({ ctx }) =>
    new DataExportService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).getLatest(),
  ),

  /** Queue a full data export in the background, or return the one already running. */
  startExport: workspaceExportProcedure.mutation(async ({ ctx }) =>
    startDataExport(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
  ),

  /**
   * Retired synchronous export, kept only so clients released before
   * background exports get a clear answer instead of NOT_FOUND.
   *
   * It used to read every exported table into memory and return it as one
   * response. For a heavy account that is hundreds of MB, and serializing it
   * blocked the server's event loop for seconds and spiked memory by several
   * times the data size. `startExport` builds the same file in the background
   * and hands out a download link instead.
   */
  exportData: workspaceExportProcedure.mutation((): never => {
    // Expected for every old client that tries it, so it stays out of the error
    // log. The shared tRPC error logger only checks the cause for the marker.
    const cause = new Error(SYNC_EXPORT_RETIRED_MESSAGE);
    markSilentTRPCErrorLog(cause);
    throw new TRPCError({
      cause,
      code: 'METHOD_NOT_SUPPORTED',
      message: SYNC_EXPORT_RETIRED_MESSAGE,
    });
  }),

  exportPdf: workspaceExportProcedure
    .input(
      z.object({
        content: z.string(),
        sessionId: z.string(),
        title: z.string().optional(),
        topicId: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { content, title } = input;
      let pdfBuffer: Buffer;
      try {
        pdfBuffer = await generatePdfFromMarkdown(content, title);
      } catch (error) {
        if (error instanceof PdfExportTimeoutError) {
          throw new TRPCError({ cause: error, code: 'TIMEOUT', message: error.message });
        }
        throw error;
      }
      return {
        filename: `${title}.pdf`,
        pdf: pdfBuffer.toString('base64'),
      };
    }),
});
