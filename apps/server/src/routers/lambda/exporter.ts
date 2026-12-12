import { marked } from 'marked';
import PDFDocument from 'pdfkit';
import { z } from 'zod';

import { withRbacPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DrizzleMigrationModel } from '@/database/models/drizzleMigration';
import { MessageModel } from '@/database/models/message';
import { SessionModel } from '@/database/models/session';
import { DataExporterRepos } from '@/database/repositories/dataExporter';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { DataExportService } from '@/server/services/dataExport';
import { startDataExport } from '@/server/services/dataExport/start';
import { type ExportDatabaseData } from '@/types/export';

const exportProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;
  const dataExporterRepos = new DataExporterRepos(ctx.serverDB, ctx.userId, wsId);
  const drizzleMigration = new DrizzleMigrationModel(ctx.serverDB);
  const messageModel = new MessageModel(ctx.serverDB, ctx.userId, wsId);
  const sessionModel = new SessionModel(ctx.serverDB, ctx.userId, wsId);

  return opts.next({
    ctx: { dataExporterRepos, drizzleMigration, messageModel, sessionModel },
  });
});
// Whole-workspace export is reserved for the unique Owner.
const workspaceExportProcedure = exportProcedure.use(withRbacPermission('workspace:delete:all'));

const REGULAR_FONT_URL =
  'https://cdn.jsdelivr.net/gh/adobe-fonts/source-han-sans@2.004R/OTF/SimplifiedChinese/SourceHanSansSC-Regular.otf';

let regularFontCache: Buffer | null = null;

const loadRegularFont = async (): Promise<Buffer> => {
  if (regularFontCache) return regularFontCache;

  const response = await fetch(REGULAR_FONT_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch font from CDN: ${response.status} ${response.statusText}`);
  }

  const fontBuffer = Buffer.from(await response.arrayBuffer());
  regularFontCache = fontBuffer;

  return fontBuffer;
};

/**
 * OpenType features fontkit applies to horizontal text by default, all switched off.
 *
 * Source Han Sans carries large contextual substitution and positioning tables, and fontkit runs
 * them over every glyph of every string pdfkit measures, so shaping was most of the export's CPU
 * time (`ccmp` alone about 80% of it). On a long line with no break opportunity (base64, minified
 * code, a long URL) pdfkit measures many slices of the same word, which is how a 60 KB export took
 * ~10 s. Without these features layout is 2–10× cheaper, most of all in that worst case. What is
 * lost is Latin kerning and ligatures, so Latin lines may wrap a little differently; CJK text,
 * which the font is there for, renders the same.
 *
 * pdfkit passes `features` straight to fontkit's `layout()`, which also accepts this object form
 * (the only one that can turn a feature off); pdfkit's type declares just the array form.
 */
const PLAIN_TEXT_FEATURES = Object.fromEntries(
  [
    'rvrn',
    'ccmp',
    'locl',
    'rlig',
    'mark',
    'mkmk',
    'calt',
    'clig',
    'liga',
    'rclt',
    'curs',
    'kern',
  ].map((feature) => [feature, false]),
) as unknown as PDFKit.Mixins.OpenTypeFeatures[];

const generatePdfFromMarkdown = async (
  markdownContent: string,
  title?: string,
): Promise<Buffer> => {
  const regularFont = await loadRegularFont();

  return new Promise((resolve, reject) => {
    try {
      const tokens = marked.lexer(markdownContent);

      const doc = new PDFDocument({
        bufferPages: true,
        margins: {
          bottom: 50,
          left: 50,
          right: 50,
          top: 50,
        },
        size: 'A4',
      });

      const chunks: Buffer[] = [];

      doc.registerFont('Regular', regularFont);
      doc.font('Regular');

      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => {
        const pdfBuffer = Buffer.concat(chunks);
        resolve(pdfBuffer);
      });
      doc.on('error', reject);

      if (title) {
        doc.fontSize(20).text(title, { align: 'center', features: PLAIN_TEXT_FEATURES });
      }
      doc.moveDown(2);

      let currentY = doc.y;

      for (const token of tokens) {
        if (currentY > 700) {
          doc.addPage();
          currentY = 50;
        }

        switch (token.type) {
          case 'heading': {
            const headingSize = Math.max(16 - (token.depth - 1) * 2, 12);
            doc.fontSize(headingSize).fillColor('#222').text(token.text, {
              continued: false,
              features: PLAIN_TEXT_FEATURES,
            });
            doc.moveDown(0.5);
            break;
          }

          case 'paragraph': {
            doc.fontSize(12).fillColor('#333').text(token.text, {
              align: 'left',
              features: PLAIN_TEXT_FEATURES,
              lineGap: 2,
            });
            doc.moveDown(1);
            break;
          }

          case 'list': {
            for (const item of token.items) {
              doc.fontSize(12).fillColor('#333').text(`• ${item.text}`, {
                features: PLAIN_TEXT_FEATURES,
                indent: 20,
                lineGap: 2,
              });
            }
            doc.moveDown(1);
            break;
          }

          case 'blockquote': {
            doc.fontSize(12).fillColor('#666').text(token.text, {
              features: PLAIN_TEXT_FEATURES,
              indent: 20,
              lineGap: 2,
            });
            doc.moveDown(1);
            break;
          }

          case 'code': {
            doc.fontSize(10).fillColor('#333').text(token.text, {
              continued: false,
              features: PLAIN_TEXT_FEATURES,
              indent: 20,
              lineGap: 1,
            });
            doc.moveDown(1);
            break;
          }

          case 'hr': {
            doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
            doc.moveDown(1);
            break;
          }

          default: {
            if ('text' in token && token.text) {
              doc.fontSize(12).fillColor('#333').text(token.text, {
                align: 'left',
                features: PLAIN_TEXT_FEATURES,
                lineGap: 2,
              });
              doc.moveDown(1);
            }
            break;
          }
        }

        currentY = doc.y;
      }

      const pages = doc.bufferedPageRange();
      for (let i = 0; i < pages.count; i++) {
        doc.switchToPage(i);
        doc
          .fontSize(8)
          .fillColor('#666')
          .text(`Page ${i + 1} of ${pages.count}`, 50, 750, {
            align: 'center',
            features: PLAIN_TEXT_FEATURES,
            width: 495,
          });
      }

      // Finalize document
      doc.end();
    } catch (error) {
      reject(
        new Error(
          `PDFKit PDF generation failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        ),
      );
    }
  });
};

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
   * Synchronous export kept for clients released before background exports;
   * it holds the request open until every table is read.
   */
  exportData: workspaceExportProcedure.mutation(async ({ ctx }): Promise<ExportDatabaseData> => {
    const data = await ctx.dataExporterRepos.export(5);
    const schemaHash = await ctx.drizzleMigration.getLatestMigrationHash();
    return { data, schemaHash };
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
      const pdfBuffer = await generatePdfFromMarkdown(content, title);
      return {
        filename: `${title}.pdf`,
        pdf: pdfBuffer.toString('base64'),
      };
    }),
});
