import type { DeckSnapshot, ShapeSnapshot, SlideSnapshot, StorySnapshot } from '@betteroffice/pptx';

export const EMU_PER_POINT = 12_700;

/**
 * `slide:<index>:<sldId>` is the id of a slide read from the file. The index
 * part moves with the slide order; `sldId` stays. A slide added in the current
 * session has a session id and gets its `sldId` once saved.
 */
export const slideRef = (slide: Pick<SlideSnapshot, 'id'>): string => {
  const saved = /^slide:\d+:(\d+)$/.exec(slide.id);
  return saved ? `s${saved[1]}` : slide.id;
};

export interface ShapeEntry {
  ref: string;
  shape: ShapeSnapshot;
}

/** Every element of a slide, groups included, with its ref in paint order. */
export const listShapes = (slide: SlideSnapshot): ShapeEntry[] => {
  const base = slideRef(slide);
  const seen = new Map<number, number>();
  const entries: ShapeEntry[] = [];
  const visit = (shapes: ShapeSnapshot[]) => {
    for (const shape of shapes) {
      // Some writers (pptxgenjs) repeat an id on one slide.
      const count = (seen.get(shape.sourceId) ?? 0) + 1;
      seen.set(shape.sourceId, count);
      // An element added in this session has no file id yet.
      const local = shape.sourceId > 0 ? String(shape.sourceId) : shape.id;
      entries.push({ ref: `${base}/${local}${count > 1 ? `~${count}` : ''}`, shape });
      visit(shape.children);
    }
  };
  visit(slide.shapes);
  return entries;
};

export const findSlide = (deck: DeckSnapshot, ref: string) => {
  const index = deck.slides.findIndex((slide) => slideRef(slide) === ref);
  return index < 0 ? undefined : { index, slide: deck.slides[index] };
};

export const findShape = (deck: DeckSnapshot, ref: string) => {
  const slide = findSlide(deck, ref.split('/')[0]);
  const entry = slide && listShapes(slide.slide).find((item) => item.ref === ref);
  return slide && entry ? { ...slide, shape: entry.shape } : undefined;
};

export const storyText = (story: StorySnapshot): string =>
  story.paragraphs.map((paragraph) => paragraph.runs.map((run) => run.text).join('')).join('\n');

export const isTable = (shape: Pick<ShapeSnapshot, 'graphic'>): boolean =>
  (shape.graphic as { type?: string } | null)?.type === 'table';

/** Table cell stories end in `:table:<row>:<column>`. */
export const tableCells = (shape: Pick<ShapeSnapshot, 'textStories'>): string[][] => {
  const rows: string[][] = [];
  for (const story of shape.textStories) {
    const cell = /:table:(\d+):(\d+)$/.exec(story.id);
    if (!cell) continue;
    (rows[Number(cell[1])] ??= [])[Number(cell[2])] = storyText(story);
  }
  return rows;
};

export const shapeText = (shape: Pick<ShapeSnapshot, 'graphic' | 'textStories'>): string =>
  isTable(shape)
    ? tableCells(shape)
        .map((row) => row.join(' | '))
        .join('\n')
    : shape.textStories.map(storyText).join('\n');

export const slideText = (slide: SlideSnapshot): string =>
  listShapes(slide)
    .map(({ shape }) => shapeText(shape))
    .filter(Boolean)
    .join('\n');

/** A placeholder without its own position draws where its layout puts it. */
export const shapeRect = (
  shape: Pick<ShapeSnapshot, 'height' | 'inherited' | 'width' | 'x' | 'y'>,
) => {
  const { height, width, x, y } = shape.inherited ?? shape;
  return { height, width, x, y };
};

export const toPoints = (emu: number): number => Math.round(emu / EMU_PER_POINT);
export const toEmu = (points: number): number => Math.round(points * EMU_PER_POINT);
