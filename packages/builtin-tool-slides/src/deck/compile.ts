import type {
  DeckSnapshot,
  LineDraft,
  ParagraphAlignment,
  ProposalEdit,
  ShapeRect,
  ShapeSnapshot,
  StorySnapshot,
  TextParagraphDraft,
  TextStyle,
} from '@betteroffice/pptx';

import { isDeckLayout, LAYOUT_PATHS } from './blankDeck';
import {
  adjustmentsOf,
  backgroundOf,
  checkColor,
  cornerRadius,
  lineShape,
  strokeOf,
  textStyle,
} from './draw';
import { readExpectation } from './expect';
import {
  findShape,
  findSlide,
  isTable,
  shapeRect,
  shapeText,
  slideText,
  storyText,
  toEmu,
  toPoints,
} from './refs';
import type { SlideChange, SlideEdit, SlideImageMap, SlideTextAlign, SlideTextRun } from './types';
import { SLIDE_EDIT_OPS, SlideEditError } from './types';

const ALIGNMENTS: Record<SlideTextAlign, ParagraphAlignment> = {
  center: 'ctr',
  justify: 'just',
  left: 'l',
  right: 'r',
};

const BULLET = '•  ';
const DEFAULT_LINE_COLOR = '#808080';
const NO_INSETS = { bottom: 0, left: 0, right: 0, top: 0 };
const REF_NAME = /^[A-Z][\w-]{0,31}$/i;

export interface CompiledEdits {
  changes: SlideChange[];
  edits: ProposalEdit[];
}

interface WorkingParagraph {
  bullet: boolean;
  style: TextStyle;
  text: string;
}

const compactStyle = (style: object): TextStyle =>
  Object.fromEntries(
    Object.entries(style).filter(
      ([key, value]) => value !== null && key !== 'caps' && key !== 'kernPt',
    ),
  );

const toWorking = (story: StorySnapshot): WorkingParagraph[] =>
  story.paragraphs.map((paragraph) => ({
    bullet: /"type":"(?:character|number|auto)/i.test(paragraph.bulletJson ?? ''),
    style: compactStyle(paragraph.runs[0]?.style ?? {}),
    text: paragraph.runs.map((run) => run.text).join(''),
  }));

/** What later edits of a batch need to know about an element, new ones included. */
type ShapeTarget = Pick<
  ShapeSnapshot,
  | 'adjustValues'
  | 'geometry'
  | 'graphic'
  | 'height'
  | 'id'
  | 'inherited'
  | 'name'
  | 'textStories'
  | 'width'
  | 'x'
  | 'y'
>;

interface ElementTarget {
  number: number | null;
  shape: ShapeTarget;
  slideId: string;
}

const ORDERS = ['front', 'back', 'forward', 'backward'] as const;

const paragraphStart = (paragraphs: WorkingParagraph[], index: number) =>
  // Each paragraph holds one more position for its break.
  paragraphs.slice(0, index).reduce((sum, item) => sum + item.text.length + 1, 0);

/**
 * Turn the agent's edits into kernel edits against the deck as it is now.
 *
 * Runs both on the server (to check a proposal and save it) and in the open
 * editor (to preview and accept it), so pending edits follow the user's own
 * changes: refs are looked up again each time and an edit whose target changed
 * is refused as `stale` instead of overwriting it.
 */
export const compileSlideEdits = (
  deck: DeckSnapshot,
  edits: SlideEdit[],
  images: SlideImageMap = {},
): CompiledEdits => {
  const output: ProposalEdit[] = [];
  const changes: SlideChange[] = [];
  const added = new Set<string>();
  /** Elements this batch adds, by their `ref`. */
  const elements = new Map<string, ElementTarget>();
  /** A blank slide added here is one change to the reader, whatever is put on it. */
  const newSlides = new Map<string, SlideChange>();
  const stories = new Map<string, WorkingParagraph[]>();
  /** Where earlier edits of this batch put an element: a later one may set only `y`. */
  const rects = new Map<string, ShapeRect>();
  // Decks from createSlides start text exactly at `x`; new boxes there must line up.
  const flushText = deck.slides.some((slide) =>
    slide.shapes.some((shape) => shape.textInsets?.left === 0),
  );
  let current = 0;

  const invalid = (message: string) => new SlideEditError('invalid', message, current);
  const stale = (message: string) => new SlideEditError('stale', message, current);

  const recordOnSlide = (slideId: string, change: SlideChange) => {
    // Finishing an element added here is part of adding it.
    const { shape } = edits[current];
    if (shape && elements.has(shape)) return;
    const slide = newSlides.get(slideId);
    if (!slide) {
      changes.push(change);
      return;
    }
    // Numbers of cards and steps say nothing about the page.
    if (change.kind !== 'addElement' || !change.after || /^\d+$/.test(change.after.trim())) return;
    slide.after = [slide.after, change.after.replaceAll(/\s+/g, ' ').trim()]
      .filter(Boolean)
      .join(' · ');
  };

  const slideTarget = (ref: string | undefined, field = 'slide') => {
    if (!ref) throw invalid(`\`${field}\` is required.`);
    if (added.has(ref)) return { id: `@${ref}`, number: null };
    const found = findSlide(deck, ref);
    if (!found) {
      throw /^s\d+$/.test(ref)
        ? stale(`Slide ${ref} is no longer in the deck.`)
        : invalid(`Unknown slide "${ref}". Use a ref from readSlides or one added by these edits.`);
    }
    return { id: found.slide.id, number: found.index + 1, slide: found.slide };
  };

  const shapeTarget = (ref: string | undefined): ElementTarget => {
    if (!ref) throw invalid('`shape` is required.');
    const own = elements.get(ref);
    if (own) return own;
    const found = findShape(deck, ref);
    if (!found) {
      throw /^s\d+\/\d+(?:~\d+)?$/.test(ref)
        ? stale(`Element ${ref} is no longer in the deck.`)
        : invalid(`Unknown element "${ref}". Use a ref from readSlides, e.g. "s256/3".`);
    }
    return { number: found.index + 1, shape: found.shape, slideId: found.slide.id };
  };

  const color = (value: string, field: string) => checkColor(value, field, invalid);

  const rect = (edit: SlideEdit, base?: ShapeRect): ShapeRect => {
    const side = (field: 'height' | 'width' | 'x' | 'y') => {
      const value = edit[field];
      if (value === undefined) {
        if (base) return base[field];
        throw invalid('`x`, `y`, `width` and `height` are required, in points.');
      }
      if (!Number.isFinite(value)) throw invalid(`\`${field}\` must be a number.`);
      return toEmu(value);
    };
    const next = { height: side('height'), width: side('width'), x: side('x'), y: side('y') };
    if (next.width <= 0 || next.height <= 0) throw invalid('Width and height must be positive.');
    if (
      next.x >= deck.widthEmu ||
      next.y >= deck.heightEmu ||
      next.x + next.width <= 0 ||
      next.y + next.height <= 0
    ) {
      throw invalid(
        `That position is off the slide (${toPoints(deck.widthEmu)} × ${toPoints(deck.heightEmu)} pt).`,
      );
    }
    return next;
  };

  const story = (shape: ShapeTarget, edit: SlideEdit): StorySnapshot => {
    if (isTable(shape)) {
      if (!edit.row || !edit.column) {
        throw invalid('This element is a table: pass 1-based `row` and `column`.');
      }
      const suffix = `:table:${edit.row - 1}:${edit.column - 1}`;
      const cell = shape.textStories.find((item) => item.id.endsWith(suffix));
      if (!cell) throw invalid(`The table has no cell at row ${edit.row}, column ${edit.column}.`);
      return cell;
    }
    const [only] = shape.textStories;
    if (!only) {
      throw invalid(`Element ${edit.shape} holds no text. Use addTextBox to put text over it.`);
    }
    return only;
  };

  /** The text as the earlier edits of this batch leave it. */
  const working = (target: StorySnapshot) => {
    const known = stories.get(target.id);
    if (known) return known;
    const next = toWorking(target);
    stories.set(target.id, next);
    return next;
  };

  /** Paragraphs of text whose parts look different. */
  const runParagraphs = (
    runs: SlideTextRun[],
    base: TextStyle,
    options: Pick<SlideEdit, 'align' | 'bullets'>,
  ): TextParagraphDraft[] => {
    const lines: TextParagraphDraft['runs'][] = [[]];
    for (const run of runs) {
      if (typeof run.text !== 'string') throw invalid('Every item of `runs` needs `text`.');
      const style = { ...base, ...textStyle(run, invalid) };
      run.text.split('\n').forEach((text, index) => {
        if (index > 0) lines.push([]);
        if (text) lines.at(-1)!.push({ style, text });
      });
    }
    return lines.map((line) => ({
      ...(options.align ? { alignment: ALIGNMENTS[options.align] } : {}),
      runs:
        line.length === 0
          ? [{ style: base, text: '' }]
          : options.bullets
            ? [{ ...line[0], text: `${BULLET}${line[0].text}` }, ...line.slice(1)]
            : line,
    }));
  };

  const setParagraphs = (storyId: string, paragraphs: TextParagraphDraft[]) => {
    output.push({ paragraphs, storyId, type: 'setStoryParagraphs' });
    stories.set(
      storyId,
      paragraphs.map((paragraph) => ({
        bullet: false,
        style: paragraph.runs[0]?.style ?? {},
        text: paragraph.runs.map((run) => run.text).join(''),
      })),
    );
  };

  const setStory = (storyId: string, paragraphs: WorkingParagraph[], text: string) => {
    const lines = text.split('\n');
    if (lines.length === paragraphs.length) {
      // Replacing inside each paragraph keeps its formatting. Back to front, so
      // earlier offsets stay valid.
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        if (lines[index] === paragraphs[index].text) continue;
        const start = paragraphStart(paragraphs, index);
        output.push({
          end: start + paragraphs[index].text.length,
          start,
          storyId,
          text: lines[index],
          type: 'replaceText',
        });
      }
    } else {
      output.push({
        paragraphs: lines.map((line, index): TextParagraphDraft => {
          const like = paragraphs[Math.min(index, paragraphs.length - 1)];
          return {
            ...(index >= paragraphs.length && like?.bullet ? { bullet: true } : {}),
            runs: [{ style: like?.style ?? {}, text: line }],
          };
        }),
        storyId,
        type: 'setStoryParagraphs',
      });
    }
    stories.set(
      storyId,
      lines.map((line, index) => ({
        ...(paragraphs[Math.min(index, paragraphs.length - 1)] ?? { bullet: false, style: {} }),
        text: line,
      })),
    );
  };

  const locate = (paragraphs: WorkingParagraph[], find: string) => {
    if (find.includes('\n')) throw invalid('`find` must stay inside one paragraph.');
    const hits: { index: number; offset: number }[] = [];
    paragraphs.forEach((paragraph, index) => {
      let offset = paragraph.text.indexOf(find);
      while (offset >= 0) {
        hits.push({ index, offset });
        offset = paragraph.text.indexOf(find, offset + find.length);
      }
    });
    if (hits.length === 0) throw stale(`The text "${find}" is no longer there.`);
    if (hits.length > 1) {
      throw invalid(`"${find}" appears ${hits.length} times; include more of the text around it.`);
    }
    return hits[0];
  };

  const registerRef = (ref: string | undefined, fallback: string) => {
    const name = ref ?? fallback;
    if (!REF_NAME.test(name)) {
      throw invalid('`ref` must start with a letter and use letters, digits, - or _.');
    }
    if (added.has(name) || elements.has(name)) {
      throw invalid(`\`ref\` "${name}" is already used.`);
    }
    if (findSlide(deck, name)) throw invalid(`\`ref\` "${name}" is the ref of an existing slide.`);
    return name;
  };

  const registerSlide = (ref: string | undefined) => {
    const name = registerRef(ref, `slide${current}`);
    added.add(name);
    return name;
  };

  /** Name a new element, so later edits of the batch can target it. */
  const registerElement = (
    edit: SlideEdit,
    slide: { id: string; number: number | null },
    shape: { geometry: string; name: string; text?: boolean } & ShapeRect,
  ) => {
    const name = registerRef(edit.ref, `element${current}`);
    const id = `@${name}`;
    elements.set(name, {
      number: slide.number,
      shape: {
        adjustValues: {},
        graphic: null,
        ...shape,
        id,
        // The kernel resolves a new text box's ref to its only story.
        textStories: shape.text ? [{ id, length: 0, paragraphs: [] } as StorySnapshot] : [],
      },
      slideId: slide.id,
    });
    return name;
  };

  const place = (slideId: string, shape: ShapeTarget) =>
    rects.get(`${slideId}/${shape.id}`) ?? shapeRect(shape);

  const nameOf = (shape: ShapeTarget) =>
    stories
      .get(shape.id)
      ?.map((item) => item.text)
      .join('\n') ||
    shapeText(shape) ||
    shape.name;

  const afterSlide = (edit: SlideEdit): string | null => {
    if (edit.after === 'start') return null;
    if (edit.after) return slideTarget(edit.after, 'after').id;
    return deck.slides.at(-1)?.id ?? null;
  };

  const apply = (edit: SlideEdit) => {
    switch (edit.op) {
      case 'replaceText': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (!edit.find) throw invalid('`find` is required.');
        if (edit.replace === undefined) throw invalid('`replace` is required.');
        const target = story(shape, edit);
        const paragraphs = working(target);
        const hit = locate(paragraphs, edit.find);
        const before = paragraphs[hit.index].text;
        const after =
          before.slice(0, hit.offset) + edit.replace + before.slice(hit.offset + edit.find.length);
        if (edit.replace.includes('\n')) {
          setStory(
            target.id,
            paragraphs,
            paragraphs.map((item, index) => (index === hit.index ? after : item.text)).join('\n'),
          );
        } else {
          const start = paragraphStart(paragraphs, hit.index) + hit.offset;
          output.push({
            end: start + edit.find.length,
            start,
            storyId: target.id,
            text: edit.replace,
            type: 'replaceText',
          });
          stories.set(
            target.id,
            paragraphs.map((item, index) =>
              index === hit.index ? { ...item, text: after } : item,
            ),
          );
        }
        recordOnSlide(slideId, { after, before, kind: 'text', slide: number });
        return;
      }

      case 'setText': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (edit.text === undefined && !edit.runs) throw invalid('`text` or `runs` is required.');
        const target = story(shape, edit);
        const paragraphs = working(target);
        const before = paragraphs.map((item) => item.text).join('\n');
        if (edit.runs) {
          setParagraphs(target.id, runParagraphs(edit.runs, paragraphs[0]?.style ?? {}, edit));
        } else {
          setStory(target.id, paragraphs, edit.text!);
        }
        recordOnSlide(slideId, {
          after: edit.runs?.map((run) => run.text).join('') ?? edit.text,
          before,
          kind: 'text',
          slide: number,
        });
        return;
      }

      case 'formatText': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        const target = story(shape, edit);
        const paragraphs = working(target);
        const patch = textStyle(edit, invalid);
        if (Object.keys(patch).length === 0 && !edit.align) {
          throw invalid(
            'Pass at least one of bold, italic, underline, strike, fontSize, fontFamily, letterSpacing, script, color, align.',
          );
        }
        let start = 0;
        let end = Math.max(paragraphStart(paragraphs, paragraphs.length) - 1, 0);
        if (edit.find) {
          const hit = locate(paragraphs, edit.find);
          start = paragraphStart(paragraphs, hit.index) + hit.offset;
          end = start + edit.find.length;
        }
        if (Object.keys(patch).length > 0) {
          output.push({ end, patch, start, storyId: target.id, type: 'formatText' });
          if (!edit.find) {
            stories.set(
              target.id,
              paragraphs.map((item) => ({ ...item, style: { ...item.style, ...patch } })),
            );
          }
        }
        if (edit.align) {
          output.push({
            alignment: ALIGNMENTS[edit.align],
            end,
            start,
            storyId: target.id,
            type: 'setParagraphAlignment',
          });
        }
        recordOnSlide(slideId, {
          after: [
            edit.fontFamily,
            edit.fontSize && `${edit.fontSize}pt`,
            edit.bold !== undefined && (edit.bold ? 'bold' : 'regular'),
            edit.italic && 'italic',
            edit.underline && 'underline',
            edit.strike && 'strikethrough',
            edit.script && edit.script !== 'normal' && `${edit.script}script`,
            edit.letterSpacing !== undefined && `spacing ${edit.letterSpacing}pt`,
            edit.color,
            edit.align,
          ]
            .filter(Boolean)
            .join(' · '),
          kind: 'format',
          slide: number,
          target: edit.find ?? (nameOf(shape) || storyText(target)),
        });
        return;
      }

      case 'moveShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        const after = rect(edit, place(slideId, shape));
        rects.set(`${slideId}/${shape.id}`, after);
        output.push({ rect: after, shapeId: shape.id, slideId, type: 'setShapeRect' });
        recordOnSlide(slideId, {
          after: `${toPoints(after.x)}, ${toPoints(after.y)} · ${toPoints(after.width)} × ${toPoints(after.height)} pt`,
          kind: 'move',
          slide: number,
          target: nameOf(shape),
        });
        return;
      }

      case 'fillShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (edit.fill === undefined) throw invalid('`fill` is required: a #rrggbb color or null.');
        const fill = edit.fill === null ? null : color(edit.fill, 'fill');
        output.push({ color: fill, shapeId: shape.id, slideId, type: 'setShapeFill' });
        recordOnSlide(slideId, {
          after: fill ?? undefined,
          kind: 'fill',
          slide: number,
          target: nameOf(shape),
        });
        return;
      }

      case 'strokeShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        const stroke = strokeOf(edit, invalid);
        if (!stroke) {
          throw invalid(
            'Pass at least one of stroke, strokeWidth, dash, startArrow, endArrow; stroke null removes the outline.',
          );
        }
        output.push({ shapeId: shape.id, slideId, stroke, type: 'setShapeStroke' });
        recordOnSlide(slideId, {
          after: [
            edit.stroke,
            edit.strokeWidth && `${edit.strokeWidth}pt`,
            edit.dash,
            edit.startArrow && `${edit.startArrow} →`,
            edit.endArrow && `→ ${edit.endArrow}`,
          ]
            .filter(Boolean)
            .join(' · '),
          kind: 'stroke',
          slide: number,
          target: nameOf(shape),
        });
        return;
      }

      case 'adjustShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        const { height, width } = place(slideId, shape);
        const adjustments = adjustmentsOf(
          edit,
          { geometry: shape.geometry, height, width },
          toEmu,
          invalid,
        );
        if (!adjustments) throw invalid('`cornerRadius` (points) or `adjust` is required.');
        output.push({ adjustments, shapeId: shape.id, slideId, type: 'setShapeAdjust' });
        const radius = cornerRadius(shape);
        recordOnSlide(slideId, {
          ...(edit.cornerRadius === undefined
            ? {
                after: Object.entries(adjustments)
                  .map(([name, value]) => `${name} ${Math.round(value * 100)}%`)
                  .join(' · '),
              }
            : {
                after: `${edit.cornerRadius} pt`,
                before: radius === undefined ? undefined : `${toPoints(radius)} pt`,
              }),
          kind: 'adjust',
          slide: number,
          target: nameOf(shape),
        });
        return;
      }

      case 'orderShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (!edit.order || !ORDERS.includes(edit.order)) {
          throw invalid(`\`order\` must be one of ${ORDERS.join(', ')}.`);
        }
        output.push({ shapeId: shape.id, slideId, to: edit.order, type: 'reorderShape' });
        recordOnSlide(slideId, {
          after: edit.order,
          kind: 'order',
          slide: number,
          target: nameOf(shape),
        });
        return;
      }

      case 'deleteShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        output.push({ shapeId: shape.id, slideId, type: 'removeShape' });
        recordOnSlide(slideId, {
          before: nameOf(shape),
          kind: 'deleteElement',
          slide: number,
        });
        return;
      }

      case 'addTextBox': {
        const slide = slideTarget(edit.slide);
        const { runs } = edit;
        const content = runs?.map((run) => run.text).join('') ?? edit.text;
        if (!content) throw invalid('`text` or `runs` is required.');
        const box = rect(edit);
        const ref = registerElement(edit, slide, {
          geometry: 'rect',
          name: 'Text',
          text: true,
          ...box,
        });
        const style = textStyle(edit, invalid);
        // A kernel bullet in a text box has no indent: PowerPoint glues it to the
        // text and the editor leaves it out. Written as text it looks the same everywhere.
        const lines = content
          .split('\n')
          .map((line) => (edit.bullets && line.trim() ? `${BULLET}${line}` : line));
        output.push({
          draft: {
            autofit: 'none',
            name: 'Text',
            rect: box,
            style,
            text: lines[0],
            ...(flushText && !edit.fill ? { textInsets: NO_INSETS } : {}),
          },
          ref,
          slideId: slide.id,
          type: 'addTextBox',
        });
        const storyId = `@${ref}`;
        if (runs) {
          setParagraphs(storyId, runParagraphs(runs, style, edit));
        } else if (lines.length > 1 || edit.align) {
          setParagraphs(
            storyId,
            lines.map((line) => ({
              ...(edit.align ? { alignment: ALIGNMENTS[edit.align] } : {}),
              runs: [{ style, text: line }],
            })),
          );
        } else {
          stories.set(storyId, [{ bullet: false, style, text: lines[0] }]);
        }
        if (edit.fill) {
          output.push({
            color: color(edit.fill, 'fill'),
            shapeId: storyId,
            slideId: slide.id,
            type: 'setShapeFill',
          });
        }
        const stroke = strokeOf(edit, invalid);
        if (stroke) {
          output.push({ shapeId: storyId, slideId: slide.id, stroke, type: 'setShapeStroke' });
        }
        recordOnSlide(slide.id, { after: content, kind: 'addElement', slide: slide.number });
        return;
      }

      case 'addShape': {
        const slide = slideTarget(edit.slide);
        const box = rect(edit);
        const geometry = edit.geometry ?? (edit.cornerRadius === undefined ? 'rect' : 'roundRect');
        const ref = registerElement(edit, slide, { geometry, name: 'Shape', ...box });
        output.push({
          draft: {
            fill: edit.fill ? color(edit.fill, 'fill') : null,
            geometry,
            name: 'Shape',
            rect: box,
          },
          ref,
          slideId: slide.id,
          type: 'addShape',
        });
        const target = { shapeId: `@${ref}`, slideId: slide.id };
        const adjustments = adjustmentsOf(edit, { geometry, ...box }, toEmu, invalid);
        if (adjustments) output.push({ ...target, adjustments, type: 'setShapeAdjust' });
        const stroke = strokeOf(edit, invalid);
        if (stroke) output.push({ ...target, stroke, type: 'setShapeStroke' });
        recordOnSlide(slide.id, { kind: 'addElement', slide: slide.number });
        return;
      }

      case 'addLine': {
        const slide = slideTarget(edit.slide);
        const point = (x: number | undefined, y: number | undefined) => {
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            throw invalid('`x`, `y`, `x2` and `y2` are required, in points.');
          }
          return { x: toEmu(x!), y: toEmu(y!) };
        };
        const from = point(edit.x, edit.y);
        const to = point(edit.x2, edit.y2);
        if (from.x === to.x && from.y === to.y) throw invalid('A line needs two different ends.');
        const { color: _none, ...style } = strokeOf(edit, invalid) ?? {};
        const ref = registerElement(edit, slide, {
          geometry: 'line',
          height: Math.abs(to.y - from.y),
          name: 'Line',
          width: Math.abs(to.x - from.x),
          x: Math.min(from.x, to.x),
          y: Math.min(from.y, to.y),
        });
        output.push({
          draft: {
            from,
            geometry: lineShape(edit.line, invalid),
            name: 'Line',
            stroke: {
              ...style,
              color: color(edit.stroke ?? DEFAULT_LINE_COLOR, 'stroke'),
              widthPt: edit.strokeWidth ?? 1,
            } as NonNullable<LineDraft['stroke']>,
            to,
          },
          ref,
          slideId: slide.id,
          type: 'addLine',
        });
        recordOnSlide(slide.id, { kind: 'addElement', slide: slide.number });
        return;
      }

      case 'addImage': {
        const slide = slideTarget(edit.slide);
        if (!edit.fileId) throw invalid('`fileId` is required.');
        const image = images[edit.fileId];
        if (!image)
          throw invalid(`Image ${edit.fileId} was not found or is not a supported image.`);
        const box = rect(edit);
        const ref = registerElement(edit, slide, { geometry: 'rect', name: 'Picture', ...box });
        output.push({
          draft: {
            contentType: image.contentType,
            mediaBase64: image.base64,
            name: 'Picture',
            rect: box,
          },
          ref,
          slideId: slide.id,
          type: 'addPicture',
        });
        recordOnSlide(slide.id, { kind: 'addElement', slide: slide.number });
        return;
      }

      case 'addSlide': {
        const after = afterSlide(edit);
        const like = edit.after && !added.has(edit.after) ? findSlide(deck, edit.after) : undefined;
        const neighbor = like?.slide ?? deck.slides.at(-1);
        // Covers and quotes of our decks carry artwork; a new page starts from the plain one.
        const layoutPartPath =
          edit.layout ??
          (isDeckLayout(neighbor?.layoutPartPath)
            ? LAYOUT_PATHS.titleOnly
            : neighbor?.layoutPartPath);
        const ref = registerSlide(edit.ref);
        output.push({
          afterSlideId: after,
          ...(layoutPartPath ? { layoutPartPath } : {}),
          ref,
          type: 'insertSlide',
        });
        const change: SlideChange = { kind: 'addSlide', slide: null };
        newSlides.set(`@${ref}`, change);
        changes.push(change);
        return;
      }

      case 'duplicateSlide': {
        const source = slideTarget(edit.slide);
        const ref = registerSlide(edit.ref);
        output.push({
          afterSlideId: edit.after ? afterSlide(edit) : source.id,
          ref,
          slideId: source.id,
          type: 'duplicateSlide',
        });
        changes.push({
          after: source.slide && slideText(source.slide).split('\n')[0],
          kind: 'addSlide',
          slide: source.number,
        });
        return;
      }

      case 'deleteSlide': {
        const target = slideTarget(edit.slide);
        output.push({ slideId: target.id, type: 'deleteSlide' });
        changes.push({
          before: target.slide && slideText(target.slide),
          kind: 'deleteSlide',
          slide: target.number,
        });
        return;
      }

      case 'moveSlide': {
        const target = slideTarget(edit.slide);
        if (!edit.after) throw invalid('`after` is required: a slide ref or "start".');
        if (edit.after === edit.slide) throw invalid('A slide cannot be moved behind itself.');
        const after = edit.after === 'start' ? null : slideTarget(edit.after, 'after');
        output.push({ afterSlideId: after?.id ?? null, slideId: target.id, type: 'moveSlide' });
        changes.push({
          kind: 'moveSlide',
          slide: target.number,
          target: target.slide && slideText(target.slide).split('\n')[0],
        });
        return;
      }

      case 'setNotes': {
        const target = slideTarget(edit.slide);
        if (edit.text === undefined) throw invalid('`text` is required.');
        output.push({ slideId: target.id, text: edit.text, type: 'setSlideNotes' });
        recordOnSlide(target.id, {
          after: edit.text,
          before: target.slide?.notes,
          kind: 'notes',
          slide: target.number,
        });
        return;
      }

      case 'setBackground': {
        const target = slideTarget(edit.slide);
        output.push({
          background: backgroundOf(edit, invalid),
          slideId: target.id,
          type: 'setSlideBackground',
        });
        recordOnSlide(target.id, {
          after: edit.gradient?.colors.join(' → ') ?? edit.fill ?? undefined,
          kind: 'background',
          slide: target.number,
        });
        return;
      }

      case 'setLayout': {
        const target = slideTarget(edit.slide);
        if (!edit.layout) throw invalid('`layout` is required: a layout path from readSlides.');
        output.push({
          layoutPartPath: edit.layout,
          slideId: target.id,
          type: 'setSlideLayout',
        });
        recordOnSlide(target.id, {
          after: edit.layout.split('/').at(-1)?.replace('.xml', ''),
          kind: 'layout',
          slide: target.number,
        });
        return;
      }

      case 'insertRow':
      case 'deleteRow':
      case 'insertColumn':
      case 'deleteColumn': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (!isTable(shape)) throw invalid(`Element ${edit.shape} is not a table.`);
        const byRow = edit.op === 'insertRow' || edit.op === 'deleteRow';
        const line = byRow ? edit.row : edit.column;
        if (!line) throw invalid(`\`${byRow ? 'row' : 'column'}\` is required, counted from 1.`);
        const at = { index: line - 1, shapeId: shape.id, slideId };
        const position = edit.position ?? 'after';
        if (edit.op === 'insertRow') {
          output.push({ ...at, cells: edit.cells, position, type: 'insertTableRow' });
        } else if (edit.op === 'insertColumn') {
          output.push({ ...at, cells: edit.cells, position, type: 'insertTableColumn' });
        } else {
          output.push({ ...at, type: byRow ? 'deleteTableRow' : 'deleteTableColumn' });
        }
        changes.push({
          after: edit.cells?.join(' | '),
          kind: 'table',
          slide: number,
          target: shapeText(shape),
        });
        return;
      }

      default: {
        throw invalid(`Unknown \`op\`. Use one of: ${SLIDE_EDIT_OPS.join(', ')}.`);
      }
    }
  };

  edits.forEach((edit, index) => {
    current = index;
    if (edit.expect !== undefined) {
      const now = readExpectation(deck, edit);
      // A missing target is reported by `apply` with its own message.
      if (now !== undefined && now !== edit.expect) {
        throw stale(`${edit.shape ?? edit.slide} changed after this edit was written.`);
      }
    }
    apply(edit);
  });

  return { changes, edits: output };
};
