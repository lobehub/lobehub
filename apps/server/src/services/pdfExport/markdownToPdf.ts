import { marked } from 'marked';
import PDFDocument from 'pdfkit';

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

export interface MarkdownToPdfInput {
  content: string;
  /** Bytes of the OpenType/TrueType font every line is set in. */
  font: Uint8Array;
  title?: string;
}

/**
 * Lays out markdown as an A4 PDF. Purely CPU-bound and synchronous from start to finish (the
 * returned promise only waits for pdfkit's stream to flush), so it runs on the PDF export worker
 * thread, never on the request thread.
 */
export const markdownToPdf = ({ content, font, title }: MarkdownToPdfInput): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    try {
      const tokens = marked.lexer(content);

      const doc = new PDFDocument({
        bufferPages: true,
        // No built-in default font: pdfkit would read Helvetica's metrics from a file next to its
        // own sources, which the bundled worker does not carry. The text font is set just below.
        font: '',
        margins: {
          bottom: 50,
          left: 50,
          right: 50,
          top: 50,
        },
        size: 'A4',
      });

      const chunks: Buffer[] = [];

      doc.registerFont('Regular', Buffer.from(font.buffer, font.byteOffset, font.byteLength));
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
        const footer = `Page ${i + 1} of ${pages.count}`;
        const { height, margins, width } = doc.page;
        doc.fontSize(8).fillColor('#666');

        // Draw inside the reserved bottom margin without starting another page.
        const x = (width - doc.widthOfString(footer, { features: PLAIN_TEXT_FEATURES })) / 2;
        const y = height - (margins.bottom + doc.currentLineHeight()) / 2;
        doc.text(footer, x, y, { features: PLAIN_TEXT_FEATURES, lineBreak: false });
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
