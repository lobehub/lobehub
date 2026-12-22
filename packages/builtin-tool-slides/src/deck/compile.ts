import type {
  DeckSnapshot,
  ParagraphAlignment,
  ProposalEdit,
  ShapeRect,
  ShapeSnapshot,
  StorySnapshot,
  TextParagraphDraft,
  TextStyle,
} from '@betteroffice/pptx';

import { isDeckLayout, LAYOUT_PATHS } from './blankDeck';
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
import type { SlideChange, SlideEdit, SlideImageMap, SlideTextAlign } from './types';
import { SLIDE_EDIT_OPS, SlideEditError } from './types';

const ALIGNMENTS: Record<SlideTextAlign, ParagraphAlignment> = {
  center: 'ctr',
  justify: 'just',
  left: 'l',
  right: 'r',
};

const HEX_COLOR = /^#[\da-f]{6}$/i;
const BULLET = '•  ';
const NO_INSETS = { bottom: 0, left: 0, right: 0, top: 0 };
const REF_NAME = /^[A-Z][\w-]{0,31}$/i;

export interface CompiledEdits {
  changes: SlideChange[];
  edits: ProposalEdit[];
}

type EditStyle = Pick<SlideEdit, 'bold' | 'color' | 'fontSize' | 'italic' | 'underline'>;

const textStyle = ({ bold, color, fontSize, italic, underline }: EditStyle): TextStyle => ({
  ...(bold === undefined ? {} : { bold }),
  ...(color === undefined ? {} : { color }),
  ...(fontSize === undefined ? {} : { fontSizePt: fontSize }),
  ...(italic === undefined ? {} : { italic }),
  ...(underline === undefined ? {} : { underline: underline ? 'sng' : 'none' }),
});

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

  const shapeTarget = (ref: string | undefined) => {
    if (!ref) throw invalid('`shape` is required.');
    const found = findShape(deck, ref);
    if (!found) {
      throw /^s\d+\/\d+(?:~\d+)?$/.test(ref)
        ? stale(`Element ${ref} is no longer in the deck.`)
        : invalid(`Unknown element "${ref}". Use a ref from readSlides, e.g. "s256/3".`);
    }
    return { number: found.index + 1, shape: found.shape, slideId: found.slide.id };
  };

  const color = (value: string, field: string) => {
    if (!HEX_COLOR.test(value)) throw invalid(`\`${field}\` must be a #rrggbb color.`);
    return value;
  };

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

  const story = (shape: ShapeSnapshot, edit: SlideEdit): StorySnapshot => {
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
    if (added.has(name)) throw invalid(`\`ref\` "${name}" is already used.`);
    if (findSlide(deck, name)) throw invalid(`\`ref\` "${name}" is the ref of an existing slide.`);
    added.add(name);
    return name;
  };

  const afterSlide = (edit: SlideEdit): string | null => {
    if (edit.after === 'start') return null;
    if (edit.after) return slideTarget(edit.after, 'after').id;
    return deck.slides.at(-1)?.id ?? null;
  };

  const apply = (edit: SlideEdit) => {
    switch (edit.op) {
      case 'replaceText': {
        const { number, shape } = shapeTarget(edit.shape);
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
        changes.push({ after, before, kind: 'text', slide: number });
        return;
      }

      case 'setText': {
        const { number, shape } = shapeTarget(edit.shape);
        if (edit.text === undefined) throw invalid('`text` is required.');
        const target = story(shape, edit);
        const paragraphs = working(target);
        const before = paragraphs.map((item) => item.text).join('\n');
        setStory(target.id, paragraphs, edit.text);
        changes.push({ after: edit.text, before, kind: 'text', slide: number });
        return;
      }

      case 'formatText': {
        const { number, shape } = shapeTarget(edit.shape);
        const target = story(shape, edit);
        const paragraphs = working(target);
        const patch = textStyle(edit);
        if (Object.keys(patch).length === 0 && !edit.align) {
          throw invalid('Pass at least one of bold, italic, underline, fontSize, color, align.');
        }
        if (edit.color) color(edit.color, 'color');
        if (edit.fontSize !== undefined && !(edit.fontSize >= 1 && edit.fontSize <= 400)) {
          throw invalid('`fontSize` must be between 1 and 400 points.');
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
        changes.push({
          after: [
            edit.fontSize && `${edit.fontSize}pt`,
            edit.bold !== undefined && (edit.bold ? 'bold' : 'regular'),
            edit.italic && 'italic',
            edit.underline && 'underline',
            edit.color,
            edit.align,
          ]
            .filter(Boolean)
            .join(' · '),
          kind: 'format',
          slide: number,
          target: edit.find ?? storyText(target),
        });
        return;
      }

      case 'moveShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        const place = `${slideId}/${shape.id}`;
        const after = rect(edit, rects.get(place) ?? shapeRect(shape));
        rects.set(place, after);
        output.push({ rect: after, shapeId: shape.id, slideId, type: 'setShapeRect' });
        changes.push({
          after: `${toPoints(after.x)}, ${toPoints(after.y)} · ${toPoints(after.width)} × ${toPoints(after.height)} pt`,
          kind: 'move',
          slide: number,
          target: shapeText(shape) || shape.name,
        });
        return;
      }

      case 'fillShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (edit.fill === undefined) throw invalid('`fill` is required: a #rrggbb color or null.');
        const fill = edit.fill === null ? null : color(edit.fill, 'fill');
        output.push({ color: fill, shapeId: shape.id, slideId, type: 'setShapeFill' });
        changes.push({
          after: fill ?? undefined,
          kind: 'fill',
          slide: number,
          target: shapeText(shape) || shape.name,
        });
        return;
      }

      case 'deleteShape': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        output.push({ shapeId: shape.id, slideId, type: 'removeShape' });
        changes.push({
          before: shapeText(shape) || shape.name,
          kind: 'deleteElement',
          slide: number,
        });
        return;
      }

      case 'addTextBox': {
        const slide = slideTarget(edit.slide);
        if (!edit.text) throw invalid('`text` is required.');
        if (edit.color) color(edit.color, 'color');
        const ref = `box${current}`;
        const style = textStyle(edit);
        // A kernel bullet in a text box has no indent: PowerPoint glues it to the
        // text and the editor leaves it out. Written as text it looks the same everywhere.
        const lines = edit.text
          .split('\n')
          .map((line) => (edit.bullets && line.trim() ? `${BULLET}${line}` : line));
        output.push({
          draft: {
            autofit: 'none',
            name: 'Text',
            rect: rect(edit),
            style,
            text: lines[0],
            ...(flushText && !edit.fill ? { textInsets: NO_INSETS } : {}),
          },
          ref,
          slideId: slide.id,
          type: 'addTextBox',
        });
        if (lines.length > 1 || edit.align) {
          output.push({
            paragraphs: lines.map((line) => ({
              ...(edit.align ? { alignment: ALIGNMENTS[edit.align] } : {}),
              runs: [{ style, text: line }],
            })),
            // The kernel resolves a new text box's ref to its only story.
            storyId: `@${ref}`,
            type: 'setStoryParagraphs',
          });
        }
        if (edit.fill) {
          output.push({
            color: color(edit.fill, 'fill'),
            shapeId: `@${ref}`,
            slideId: slide.id,
            type: 'setShapeFill',
          });
        }
        recordOnSlide(slide.id, { after: edit.text, kind: 'addElement', slide: slide.number });
        return;
      }

      case 'addShape': {
        const slide = slideTarget(edit.slide);
        const geometry = edit.geometry ?? 'rect';
        output.push({
          draft: {
            fill: edit.fill ? color(edit.fill, 'fill') : null,
            geometry,
            name: 'Shape',
            rect: rect(edit),
          },
          slideId: slide.id,
          type: 'addShape',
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
        output.push({
          draft: {
            contentType: image.contentType,
            mediaBase64: image.base64,
            name: 'Picture',
            rect: rect(edit),
          },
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
        const layoutPartPath = isDeckLayout(neighbor?.layoutPartPath)
          ? LAYOUT_PATHS.titleOnly
          : neighbor?.layoutPartPath;
        const ref = registerRef(edit.ref, `slide${current}`);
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
        const ref = registerRef(edit.ref, `slide${current}`);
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
        if (!edit.fill) throw invalid('`fill` is required: a #rrggbb color.');
        output.push({
          background: { color: { rgb: color(edit.fill, 'fill').slice(1) }, type: 'solid' },
          slideId: target.id,
          type: 'setSlideBackground',
        });
        recordOnSlide(target.id, { after: edit.fill, kind: 'background', slide: target.number });
        return;
      }

      case 'insertRow':
      case 'deleteRow':
      case 'insertColumn':
      case 'deleteColumn': {
        const { number, shape, slideId } = shapeTarget(edit.shape);
        if (!isTable(shape)) throw invalid(`Element ${edit.shape} is not a table.`);
        const byRow = edit.op === 'insertRow' || edit.op === 'deleteRow';
        const place = byRow ? edit.row : edit.column;
        if (!place) throw invalid(`\`${byRow ? 'row' : 'column'}\` is required, counted from 1.`);
        const at = { index: place - 1, shapeId: shape.id, slideId };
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
