import type { DeckSnapshot, ShapeSnapshot } from '@betteroffice/pptx';

import { isTable, listShapes, shapeRect, shapeText, slideRef, tableCells, toPoints } from './refs';

const describeStyle = (shape: ShapeSnapshot): string => {
  const style = shape.textStories[0]?.paragraphs.find((item) => item.runs.length > 0)?.runs[0]
    ?.style;
  if (!style) return '';
  return [
    style.fontSizePt && `${style.fontSizePt}pt`,
    style.bold && 'bold',
    style.color,
    style.fontFamily,
  ]
    .filter(Boolean)
    .join(' ');
};

const describeShape = (shape: ShapeSnapshot): string => {
  const placeholder = shape.placeholder as { placeholderType?: string | null } | null;
  if (placeholder) return placeholder.placeholderType ?? 'body';
  if (isTable(shape)) return 'table';
  const graphic = shape.graphic as { type?: string } | null;
  if (graphic?.type) return graphic.type;
  if (shape.kind === 'picture' || shape.kind === 'group') return shape.kind;
  if (shape.textStories.some((story) => story.length > 1)) return 'text';
  return shape.geometry || 'shape';
};

const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

/**
 * The deck as the model reads it: refs, positions in points, text and notes.
 * Slides past `maxChars` are listed by number only, so the model can ask for them.
 */
export const describeDeck = (
  deck: DeckSnapshot,
  options: { maxChars?: number; slides?: number[] } = {},
): string => {
  const { maxChars = 40_000, slides: wanted } = options;
  const lines = [
    `${deck.slides.length} slides, ${toPoints(deck.widthEmu)} × ${toPoints(deck.heightEmu)} pt`,
  ];
  let used = 0;
  const skipped: number[] = [];

  deck.slides.forEach((slide, index) => {
    if (wanted && !wanted.includes(index + 1)) return;
    const parts = [
      `\n## Slide ${index + 1} [${slideRef(slide)}]${slide.hidden ? ' (hidden)' : ''}`,
    ];
    for (const { ref, shape } of listShapes(slide)) {
      const { height, width, x, y } = shapeRect(shape);
      const style = describeStyle(shape);
      const fill = shape.fill?.color?.rgb;
      parts.push(
        `- [${ref}] ${describeShape(shape)} "${shape.name}" at ${toPoints(x)},${toPoints(y)} size ${toPoints(width)}×${toPoints(height)}${fill ? ` · fill #${fill.replace('#', '').slice(0, 6)}` : ''}${style ? ` · ${style}` : ''}`,
      );
      if (isTable(shape)) {
        parts.push(
          tableCells(shape)
            .map((row, rowIndex) => `    row ${rowIndex + 1}: ${row.join(' | ')}`)
            .join('\n'),
        );
      } else {
        const text = shapeText(shape);
        if (text) parts.push(indent(text));
      }
    }
    if (slide.notes) parts.push(`Notes:\n${indent(slide.notes)}`);

    const block = parts.join('\n');
    if (used + block.length > maxChars && used > 0) {
      skipped.push(index + 1);
      return;
    }
    used += block.length;
    lines.push(block.length > maxChars ? `${block.slice(0, maxChars)}\n[truncated]` : block);
  });

  if (skipped.length > 0) {
    lines.push(`\nNot shown for length: slides ${skipped.join(', ')}. Read them with \`slides\`.`);
  }
  return lines.join('\n');
};
