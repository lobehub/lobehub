import type { PresentationHandle, TextStyle } from '@betteroffice/pptx';

import type { SlideItem, SlideSpec } from '../types';
import type { DeckTheme } from './blankDeck';
import { contrast, DECK_MARGIN, DECK_WIDTH, FRAMES, LAYOUT_PATHS, mix, SIZES } from './blankDeck';
import { toEmu } from './refs';

const CONTENT_WIDTH = DECK_WIDTH - DECK_MARGIN * 2;
const BODY_TOP = 126;
const BODY_HEIGHT = 358;
const LINE_HEIGHT = 1.35;
/** Lines break before punctuation and whole words, so few of them are full. */
const LINE_FILL = 0.93;

interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** Rough advance width in ems: CJK and full-width characters take one. */
const textWidth = (text: string) => {
  let width = 0;
  for (const char of text) width += /[\u2E80-\uFFEF]/.test(char) ? 1 : 0.55;
  return width;
};

export const estimateLines = (text: string, width: number, fontSize: number) =>
  text
    .split('\n')
    .reduce(
      (sum, line) =>
        sum + Math.max(1, Math.ceil((textWidth(line) * fontSize) / (width * LINE_FILL))),
      0,
    );

/** The largest size, stepping down from `max`, at which the text fits the box. */
export const fitFontSize = (
  text: string,
  box: Pick<Box, 'height' | 'width'>,
  max: number,
  min = 11,
) => {
  for (let size = max; size > min; size -= 1) {
    if (estimateLines(text, box.width, size) * size * LINE_HEIGHT <= box.height) return size;
  }
  return min;
};

/** A slightly smaller size when that saves a line, so no word or character is left alone on it. */
const withoutOrphan = (text: string, width: number, size: number) => {
  const lines = estimateLines(text, width, size);
  for (let smaller = size - 1; smaller >= size * 0.82; smaller--) {
    if (estimateLines(text, width, smaller) < lines) return smaller;
  }
  return size;
};

interface TextRun {
  style?: TextStyle;
  text: string;
}

class SlideWriter {
  constructor(
    private readonly handle: PresentationHandle,
    readonly slideId: string,
    private readonly theme: DeckTheme,
  ) {}

  private slide() {
    return this.handle.snapshot().slides.find((slide) => slide.id === this.slideId)!;
  }

  /** Fill the layout's own placeholder, so outline view and layouts keep working. */
  placeholder(kinds: (string | null)[], paragraphs: TextRun[][], box?: Box) {
    const shape = this.slide().shapes.find((item) =>
      kinds.includes(
        (item.placeholder as { placeholderType?: string | null } | null)?.placeholderType ?? null,
      ),
    );
    if (!shape) return;
    if (!paragraphs.some((runs) => runs.some(({ text }) => text))) {
      this.handle.removeShape(this.slideId, shape.id);
      return;
    }
    this.handle.setStoryParagraphs(
      shape.textStories[0].id,
      paragraphs.map((runs) => ({ runs })),
    );
    if (box) this.handle.setShapeRect(this.slideId, shape.id, this.rect(box));
  }

  /** One text in a placeholder, smaller than the layout says only when it has to be. */
  fitted(
    kinds: (string | null)[],
    text: string,
    [, , width, height]: readonly [number, number, number, number],
    size: number,
    /** Where the text goes when not where the layout puts it. */
    box?: Box,
  ) {
    const fits = withoutOrphan(text, width, fitFontSize(text, { height, width }, size, 16));
    const style = fits < size ? { fontSizePt: fits } : undefined;
    this.placeholder(
      kinds,
      text.split('\n').map((line) => [{ style, text: line }]),
      box,
    );
    return fits;
  }

  text(box: Box, text: string, style: TextStyle, align?: 'ctr' | 'r') {
    const { shapeId } = this.handle.addTextBox(this.slideId, {
      autofit: 'none',
      name: 'Text',
      rect: this.rect(box),
      style: { color: this.theme.text, ...style },
      text: '',
      textInsets: { bottom: 0, left: 0, right: 0, top: 0 },
    });
    const story = this.slide().shapes.find((shape) => shape.id === shapeId)!.textStories[0];
    this.handle.setStoryParagraphs(
      story.id,
      text.split('\n').map((line) => ({
        ...(align ? { alignment: align } : {}),
        runs: [{ style: { color: this.theme.text, ...style }, text: line }],
      })),
    );
  }

  shape(box: Box, fill: string, { adjust, geometry = 'rect', name = 'Shape' }: ShapeOptions = {}) {
    const { shapeId } = this.handle.addShape(this.slideId, {
      fill,
      geometry,
      name,
      rect: this.rect(box),
    });
    if (adjust) this.handle.setShapeAdjust(this.slideId, shapeId, adjust);
  }

  private rect = ({ height, width, x, y }: Box) => ({
    height: toEmu(height),
    width: toEmu(width),
    x: toEmu(x),
    y: toEmu(y),
  });
}

interface ShapeOptions {
  /** Shape handles, as fractions of the shorter side. */
  adjust?: Record<string, number>;
  geometry?: string;
  name?: string;
}

/** Points a text needs at a size, with its line spacing. */
const textHeight = (text: string, width: number, size: number) =>
  text ? estimateLines(text, width, size) * size * LINE_HEIGHT : 0;

/** One size for a row of blocks, so they read as a set. */
const sharedSize = (
  texts: (string | undefined)[],
  box: Pick<Box, 'height' | 'width'>,
  max: number,
  min: number,
) => Math.min(max, ...texts.map((text) => fitFontSize(text ?? '', box, max, min)));

const tallest = (
  items: SlideItem[],
  pick: (item: SlideItem) => string | undefined,
  width: number,
  size: number,
) => Math.max(0, ...items.map((item) => textHeight(pick(item) ?? '', width, size)));

const ordinal = (index: number) => String(index + 1).padStart(2, '0');

const bullets = (writer: SlideWriter, items: SlideItem[], theme: DeckTheme) => {
  const lines = items.map((item) => {
    const colon = /[\u2E80-\uFFEF]/.test(`${item.title}${item.text}`) ? '：' : ': ';
    return [`${item.title ?? ''}${item.title && item.text ? colon : ''}`, item.text ?? ''];
  });
  const [, , width, height] = FRAMES.list;
  // Bullets are indented, and every paragraph has space before it.
  const size = fitFontSize(
    lines.map((line) => line.join('')).join('\n'),
    { height: height - items.length * 20, width: width - 24 },
    items.length <= 4 ? 28 : SIZES.list,
    12,
  );
  const style = size === SIZES.list ? undefined : { fontSizePt: size };
  writer.placeholder(
    [null, 'obj'],
    lines.map(([title, text]) => [
      ...(title ? [{ style: { ...style, bold: true }, text: title }] : []),
      ...(text ? [{ style: title ? { ...style, color: theme.textMuted } : style, text }] : []),
    ]),
  );
};

const cards = (writer: SlideWriter, items: SlideItem[], theme: DeckTheme) => {
  const columns = items.length <= 3 ? items.length : Math.ceil(items.length / 2);
  const rows = Math.ceil(items.length / columns);
  const gap = 12;
  const padding = columns > 3 ? 18 : 24;
  const width = (CONTENT_WIDTH - gap * (columns - 1)) / columns;
  const height = (BODY_HEIGHT - gap * (rows - 1)) / rows;
  const inner = width - padding * 2;
  const markSize = rows === 1 ? 48 : 20;
  const markHeight = markSize * LINE_HEIGHT;
  const titleSize = sharedSize(
    items.map((item) => item.title),
    { height: rows === 1 ? 72 : 32, width: inner },
    rows === 1 ? 26 : 21,
    12,
  );
  const titleHeight = tallest(items, (item) => item.title, inner, titleSize);
  const titleGap = titleHeight > 0 ? 6 : 0;
  const room = height - padding * 2 - markHeight - titleHeight - titleGap - 4;
  const textSize = sharedSize(
    items.map((item) => item.text),
    { height: room, width: inner },
    rows === 1 ? 18 : 16,
    10,
  );
  const textBox = Math.min(
    room,
    tallest(items, (item) => item.text, inner, textSize),
  );
  // Text hangs from one line in every card and ends at the bottom padding.
  const titleTop = height - padding - textBox - titleGap - titleHeight;

  items.forEach((item, index) => {
    const x = DECK_MARGIN + (index % columns) * (width + gap);
    const y = BODY_TOP + Math.floor(index / columns) * (height + gap);
    const box = { width: inner, x: x + padding };
    writer.shape({ height, width, x, y }, theme.surface, { name: 'Card' });
    writer.text({ ...box, height: markHeight, y: y + padding - 4 }, ordinal(index), {
      bold: true,
      color: theme.accent,
      fontSizePt: markSize,
    });
    if (item.title) {
      writer.text({ ...box, height: titleHeight, y: y + titleTop }, item.title, {
        bold: true,
        fontSizePt: titleSize,
      });
    }
    if (item.text) {
      writer.text(
        { ...box, height: textBox, y: y + titleTop + titleHeight + titleGap },
        item.text,
        { color: theme.textMuted, fontSizePt: textSize },
      );
    }
  });
};

const METRIC_LEAD_WIDTH = 392;

interface PanelColors {
  figure: string;
  fill: string;
  text: string;
  title: string;
}

const metricPanel = (
  writer: SlideWriter,
  item: SlideItem,
  { width, x }: Pick<Box, 'width' | 'x'>,
  colors: PanelColors,
) => {
  const padding = 32;
  const inner = width - padding * 2;
  const box = { width: inner, x: x + padding };
  const bottom = BODY_TOP + BODY_HEIGHT - padding;
  writer.shape({ height: BODY_HEIGHT, width, x, y: BODY_TOP }, colors.fill, { name: 'Card' });

  const value = item.value ?? '';
  const valueSize = fitFontSize(value, { height: 140, width: inner }, 100, 28);
  writer.text(
    { ...box, height: textHeight(value, inner, valueSize), y: BODY_TOP + padding - 8 },
    value,
    { bold: true, color: colors.figure, fontSizePt: valueSize },
  );
  const text = item.text ?? '';
  const textSize = fitFontSize(text, { height: 84, width: inner }, 18, 11);
  const textBox = textHeight(text, inner, textSize);
  if (text) {
    writer.text({ ...box, height: textBox, y: bottom - textBox }, text, {
      color: colors.text,
      fontSizePt: textSize,
    });
  }
  if (item.title) {
    const size = fitFontSize(item.title, { height: 40, width: inner }, 26, 14);
    const height = textHeight(item.title, inner, size);
    writer.text({ ...box, height, y: bottom - textBox - 6 - height }, item.title, {
      bold: true,
      color: colors.title,
      fontSizePt: size,
    });
  }
};

/** The first figure leads; the others line up next to it. */
const metrics = (writer: SlideWriter, items: SlideItem[], theme: DeckTheme) => {
  const [lead, ...others] = items;
  const pair = others.length === 1;
  const leadWidth =
    others.length === 0 ? CONTENT_WIDTH : pair ? (CONTENT_WIDTH - 12) / 2 : METRIC_LEAD_WIDTH;
  metricPanel(
    writer,
    lead,
    { width: leadWidth, x: DECK_MARGIN },
    {
      fill: theme.accent,
      figure: theme.onAccent,
      text: mix(theme.onAccent, theme.accent, 0.84),
      title: theme.onAccent,
    },
  );
  if (pair) {
    metricPanel(
      writer,
      others[0],
      { width: leadWidth, x: DECK_MARGIN + leadWidth + 12 },
      {
        fill: theme.surface,
        figure: theme.accent,
        text: theme.textMuted,
        title: theme.text,
      },
    );
    return;
  }
  if (others.length === 0) return;
  const x = DECK_MARGIN + leadWidth + 36;
  const width = DECK_WIDTH - DECK_MARGIN - x;
  const row = BODY_HEIGHT / others.length;
  const figureWidth = 172;
  const sideWidth = width - figureWidth - 16;
  const figureSize = sharedSize(
    others.map((item) => item.value),
    { height: Math.min(row - 12, 76), width: figureWidth },
    50,
    14,
  );
  const titleSize = sharedSize(
    others.map((item) => item.title),
    { height: Math.min(30, row * 0.4), width: sideWidth },
    20,
    10,
  );
  const titleHeight = tallest(others, (item) => item.title, sideWidth, titleSize);
  const room = Math.max(row - titleHeight - 20, 12);
  const noteSize = sharedSize(
    others.map((item) => item.text),
    { height: room, width: sideWidth },
    16,
    9,
  );

  others.forEach((item, index) => {
    const y = BODY_TOP + row * index;
    if (index > 0) writer.shape({ height: 1, width, x, y }, theme.line, { name: 'Line' });
    const figure = figureSize * LINE_HEIGHT;
    writer.text(
      { height: figure, width: figureWidth, x, y: y + (row - figure) / 2 },
      item.value ?? '',
      { bold: true, color: theme.accent, fontSizePt: figureSize },
    );
    const note = Math.min(room, textHeight(item.text ?? '', sideWidth, noteSize));
    const title = item.title ? titleHeight : 0;
    const top = y + (row - title - note - (title && note ? 4 : 0)) / 2;
    const side = { width: sideWidth, x: x + figureWidth + 16 };
    if (item.title) {
      writer.text({ ...side, height: title, y: top }, item.title, {
        bold: true,
        fontSizePt: titleSize,
      });
    }
    if (item.text) {
      writer.text({ ...side, height: note, y: top + title + (title ? 4 : 0) }, item.text, {
        color: theme.textMuted,
        fontSizePt: noteSize,
      });
    }
  });
};

/** Steps on one arrow that gets stronger toward the end. */
const timeline = (writer: SlideWriter, items: SlideItem[], theme: DeckTheme) => {
  const band = 84;
  const tip = 24;
  const gap = 6;
  const count = items.length;
  const width = (CONTENT_WIDTH - gap * (count - 1)) / count;
  const padding = count > 5 ? 12 : 20;
  const titleWidth = width - tip - 16;
  const titles = items.map((item) => item.title);
  const oneLine = sharedSize(titles, { height: 36, width: titleWidth }, 26, 10);
  const singleLine = titles.every((title) => estimateLines(title ?? '', titleWidth, oneLine) === 1);
  // A short name broken in two reads worse than a smaller one.
  const titleSize =
    singleLine && oneLine >= 15
      ? oneLine
      : sharedSize(titles, { height: band - 16, width: titleWidth }, 20, 10);
  const inner = width - padding * 2;
  const room = BODY_HEIGHT - band - gap - padding * 2;
  const textSize = sharedSize(
    items.map((item) => item.text),
    { height: room, width: inner },
    Math.min(20, Math.max(titleSize, 14)),
    10,
  );
  const textBox = Math.min(
    room,
    tallest(items, (item) => item.text, inner, textSize),
  );
  // Cards as tall as their text, the whole row a little above the middle.
  const height = textBox > 0 ? Math.max(textBox + padding * 2, 168) : 0;
  const start = BODY_TOP + (BODY_HEIGHT - band - gap - height) * 0.35;
  const top = start + band + gap;

  items.forEach((item, index) => {
    const x = DECK_MARGIN + index * (width + gap);
    const color = mix(theme.accent, theme.accentSoft, count > 1 ? index / (count - 1) : 1);
    const ink =
      contrast(color, theme.onAccent) > contrast(color, theme.text) ? theme.onAccent : theme.text;
    const last = index === count - 1;
    writer.shape({ height: band, width: width + (last ? 0 : tip), x, y: start }, color, {
      adjust: { adj: tip / band },
      geometry: index === 0 ? 'homePlate' : 'chevron',
      name: 'Step',
    });
    if (item.title) {
      const lines = textHeight(item.title, titleWidth, titleSize);
      const left = index === 0 ? padding : tip + 12;
      writer.text(
        {
          height: lines,
          width: titleWidth,
          x: x + left,
          y: start + (band - lines) / 2,
        },
        item.title,
        { bold: true, color: ink, fontSizePt: titleSize },
      );
    }
    if (height > 0) writer.shape({ height, width, x, y: top }, theme.surface, { name: 'Card' });
    if (item.text) {
      writer.text({ height: textBox, width: inner, x: x + padding, y: top + padding }, item.text, {
        fontSizePt: textSize,
      });
    }
  });
};

const unquoted = (text: string) => text.trim().replace(/^[“"「『](.+)[”"」』]$/s, '$1');

const quote = (writer: SlideWriter, spec: SlideSpec, items: SlideItem[], theme: DeckTheme) => {
  const words = items.flatMap((item) => [item.title, item.text]).filter(Boolean);
  const text = unquoted(words.join('\n') || spec.title);
  const [x, y, width] = FRAMES.quote;
  const size = writer.fitted(['title'], text, FRAMES.quote, SIZES.quote);
  // The source follows the last line, however long the quote is.
  writer.fitted(['body'], spec.subtitle ?? '', FRAMES.quoteSource, SIZES.quoteSource, {
    height: FRAMES.quoteSource[3],
    width,
    x,
    y: y + textHeight(text, width, size) + 24,
  });
  writer.text({ height: 130, width: 120, x: DECK_MARGIN + 34, y: 48 }, '“', {
    bold: true,
    color: theme.accent,
    fontFamily: 'Georgia',
    fontSizePt: 150,
  });
};

const cover = (writer: SlideWriter, spec: SlideSpec) => {
  writer.fitted(['ctrTitle'], spec.title, FRAMES.coverTitle, SIZES.coverTitle);
  writer.fitted(['subTitle'], spec.subtitle ?? '', FRAMES.coverSubtitle, SIZES.coverSubtitle);
};

const section = (writer: SlideWriter, spec: SlideSpec, number: number, theme: DeckTheme) => {
  writer.fitted(['title'], spec.title, FRAMES.sectionTitle, SIZES.sectionTitle);
  writer.fitted(['body'], spec.subtitle ?? '', FRAMES.sectionSubtitle, SIZES.sectionSubtitle);
  writer.text(
    { height: 300, width: 330, x: DECK_WIDTH - 330 - 32, y: 216 },
    String(number),
    { bold: true, color: mix(theme.onAccent, theme.accent, 0.22), fontSizePt: 240 },
    'r',
  );
};

const layoutOf = (spec: SlideSpec): string => {
  if (spec.layout === 'cover' || spec.layout === 'closing') return LAYOUT_PATHS.cover;
  if (spec.layout === 'section') return LAYOUT_PATHS.section;
  if (spec.layout === 'quote') return LAYOUT_PATHS.quote;
  if (spec.layout === 'bullets') return LAYOUT_PATHS.content;
  return LAYOUT_PATHS.titleOnly;
};

/**
 * Lay out every slide on a deck made by `buildBlankDeck`. Titles go into the
 * layout's placeholders; other blocks are ordinary editable elements.
 */
export const buildDeck = (handle: PresentationHandle, slides: SlideSpec[], theme: DeckTheme) => {
  const blankId = handle.snapshot().slides[0].id;
  let sections = 0;

  slides.forEach((spec, index) => {
    const items = spec.items?.filter((item) => item.title || item.text || item.value) ?? [];
    const { slideId } = handle.insertSlide(index + 1, layoutOf(spec), {
      instantiatePlaceholders: true,
    });
    const writer = new SlideWriter(handle, slideId, theme);

    if (spec.layout === 'cover' || spec.layout === 'closing') cover(writer, spec);
    else if (spec.layout === 'section') section(writer, spec, ++sections, theme);
    else if (spec.layout === 'quote') quote(writer, spec, items, theme);
    else if (spec.layout === 'bullets') {
      writer.fitted(['title'], spec.title, FRAMES.listTitle, SIZES.listTitle);
      bullets(writer, items, theme);
    } else {
      writer.fitted(['title'], spec.title, FRAMES.title, SIZES.title);
      if (items.length > 0) {
        if (spec.layout === 'metrics') metrics(writer, items, theme);
        else if (spec.layout === 'timeline') timeline(writer, items, theme);
        else cards(writer, items, theme);
      }
    }
    if (spec.notes) handle.setSlideNotes(slideId, spec.notes);
  });

  handle.deleteSlide(blankId);
};
