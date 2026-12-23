import type { BuiltinToolManifest } from '@lobechat/types';

import { SLIDE_EDIT_OPS } from './deck/types';
import { systemPrompt } from './systemRole';
import {
  MAX_SLIDE_EDITS,
  MAX_SLIDE_ITEMS,
  MAX_SLIDES,
  SLIDE_LAYOUTS,
  SlidesApiName,
  SlidesIdentifier,
} from './types';

const fileId = {
  description:
    'File id of the deck (file_…): from createSlides, listSlides, or an attached .pptx. Any earlier file id of the same deck works too and opens its latest version.',
  type: 'string',
};

const points = (description: string) => ({
  description: `${description}, in points.`,
  type: 'number',
});

const text = (description: string) => ({ description, type: 'string' });

const STYLE_FIELDS =
  'bold?, italic?, underline?, strike?, fontSize?, fontFamily?, color?, letterSpacing?, script?';

const styleProperties = {
  bold: { type: 'boolean' },
  color: text('Text color as #rrggbb.'),
  fontFamily: text('Font of the text, e.g. "Inter". Leave out to keep the font of the deck.'),
  fontSize: { description: 'Points.', type: 'number' },
  italic: { type: 'boolean' },
  letterSpacing: { description: 'Extra space between characters, in points.', type: 'number' },
  script: { enum: ['normal', 'sub', 'super'], type: 'string' },
  strike: { type: 'boolean' },
  underline: { type: 'boolean' },
};

const arrow = (description: string) => ({
  description,
  enum: ['none', 'triangle', 'arrow', 'stealth', 'diamond', 'oval'],
  type: 'string',
});

const editSchema = {
  additionalProperties: false,
  properties: {
    ...styleProperties,
    adjust: {
      additionalProperties: { type: 'number' },
      description:
        'adjustShape, addShape: settings of a preset shape by name, each a fraction from 0 to 1, e.g. {"adj": 0.3}. For rounded corners use cornerRadius.',
      type: 'object',
    },
    after: text(
      'addSlide, duplicateSlide, moveSlide: ref of the slide to go behind, or "start". addSlide defaults to the end.',
    ),
    align: { enum: ['left', 'center', 'right', 'justify'], type: 'string' },
    arrowSize: { enum: ['small', 'medium', 'large'], type: 'string' },
    bullets: { description: 'addTextBox: one bullet per line.', type: 'boolean' },
    cells: {
      description: 'insertRow, insertColumn: text of the new cells.',
      items: { type: 'string' },
      type: 'array',
    },
    column: { description: 'Table column, counted from 1.', type: 'integer' },
    cornerRadius: points('adjustShape, addShape: corner radius of a roundRect'),
    dash: { enum: ['solid', 'dash', 'dot', 'dashDot', 'longDash'], type: 'string' },
    endArrow: arrow('addLine, strokeShape: head at the end of a line.'),
    fileId: text('addImage: file id of the picture.'),
    fill: {
      description:
        'fillShape, addShape, addTextBox, setBackground: #rrggbb; null removes the fill in fillShape.',
      type: ['string', 'null'],
    },
    find: text(
      'replaceText (required), formatText: exact text inside one paragraph; must appear once in the element.',
    ),
    geometry: text(
      'addShape: preset shape, e.g. rect, roundRect, ellipse, triangle, rightArrow, chevron. Defaults to rect.',
    ),
    gradient: {
      additionalProperties: false,
      description:
        'setBackground: linear gradient instead of fill. angle 0 runs left to right, 90 top to bottom.',
      properties: {
        angle: { type: 'number' },
        colors: { items: { type: 'string' }, maxItems: 8, minItems: 2, type: 'array' },
      },
      required: ['colors'],
      type: 'object',
    },
    height: points('Height'),
    layout: text('setLayout, addSlide: path of a layout, as readSlides lists it.'),
    line: {
      description:
        'addLine: straight (default), elbow (two bends), corner (one bend), curve (S-shaped), arc (quarter of an ellipse).',
      enum: ['straight', 'elbow', 'corner', 'curve', 'arc'],
      type: 'string',
    },
    op: {
      description: [
        'replaceText {shape, find, replace}',
        'setText {shape, text or runs} replaces all text of an element; \\n starts a paragraph',
        `formatText {shape, find?, align?, ${STYLE_FIELDS}}`,
        'moveShape {shape, x?, y?, width?, height?} moves or resizes',
        'fillShape {shape, fill}',
        'strokeShape {shape, stroke?, strokeWidth?, dash?, startArrow?, endArrow?, arrowSize?} outlines a shape or restyles a line; stroke null removes it',
        'adjustShape {shape, cornerRadius or adjust}',
        'orderShape {shape, order} changes what covers what',
        'deleteShape {shape}',
        `addTextBox {slide, text or runs, x, y, width, height, align?, bullets?, fill?, stroke?, ref?, ${STYLE_FIELDS}}`,
        'addShape {slide, x, y, width, height, geometry?, fill?, stroke?, strokeWidth?, dash?, cornerRadius?, adjust?, ref?}',
        'addLine {slide, x, y, x2, y2, line?, stroke?, strokeWidth?, dash?, startArrow?, endArrow?, arrowSize?, ref?}',
        'addImage {slide, fileId, x, y, width, height, ref?}',
        'addSlide {after?, layout?, ref?} adds an empty slide',
        'duplicateSlide {slide, after?, ref?}',
        'deleteSlide {slide}',
        'moveSlide {slide, after}',
        'setNotes {slide, text}',
        'setBackground {slide, fill or gradient}',
        'setLayout {slide, layout}',
        'insertRow / insertColumn {shape, row or column, position?, cells?}, deleteRow / deleteColumn {shape, row or column}',
        'In a table, pass row and column to replaceText, setText and formatText.',
      ].join('; '),
      enum: [...SLIDE_EDIT_OPS],
      type: 'string',
    },
    order: { enum: ['front', 'back', 'forward', 'backward'], type: 'string' },
    position: {
      description: 'insertRow, insertColumn: side of `row` / `column`. Defaults to after.',
      enum: ['before', 'after'],
      type: 'string',
    },
    ref: text(
      'addSlide, duplicateSlide and every other add: a name later edits in this call use as `slide` or `shape`.',
    ),
    replace: text('replaceText: the new text.'),
    row: { description: 'Table row, counted from 1.', type: 'integer' },
    runs: {
      description:
        'addTextBox, setText: text whose parts look different, in order. Each part may set its own style; \\n starts a paragraph.',
      items: {
        additionalProperties: false,
        properties: { ...styleProperties, text: { type: 'string' } },
        required: ['text'],
        type: 'object',
      },
      type: 'array',
    },
    shape: text(
      'Element ref from readSlides, e.g. "s256/3", or the ref of an element added in this call.',
    ),
    slide: text(
      'Slide ref from readSlides, e.g. "s256", or the ref of a slide added in this call.',
    ),
    startArrow: arrow('addLine, strokeShape: head at the start of a line.'),
    stroke: {
      description: 'addShape, addTextBox, addLine, strokeShape: outline color as #rrggbb.',
      type: ['string', 'null'],
    },
    strokeWidth: points('Outline width'),
    text: text('setText, addTextBox, setNotes: the new text.'),
    width: points('Width'),
    x: points('Left edge; start of a line'),
    x2: points('addLine: end of the line'),
    y: points('Top edge; start of a line'),
    y2: points('addLine: end of the line'),
  },
  required: ['op'],
  type: 'object',
};

export const SlidesManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        'Create a PowerPoint deck. The user gets a card that opens it in the slides editor. Send every slide in one call.',
      name: SlidesApiName.createSlides,
      parameters: {
        additionalProperties: false,
        properties: {
          accentColor: text(
            'The one color the whole deck is built from, as #rrggbb: covers, figures, artwork. Pick a saturated one that suits the topic or the brand.',
          ),
          slides: {
            items: {
              additionalProperties: false,
              properties: {
                items: {
                  description:
                    'Content blocks. bullets: 2–7. cards: 2–6. metrics: 2–4, each with value; the first is shown largest. timeline: 3–6 in order. quote: leave out and put the quote in title. Not used by cover, section and closing.',
                  items: {
                    additionalProperties: false,
                    properties: {
                      text: text('Supporting text.'),
                      title: text('Short heading.'),
                      value: text('metrics: the figure, e.g. "+23%".'),
                    },
                    type: 'object',
                  },
                  maxItems: MAX_SLIDE_ITEMS,
                  type: 'array',
                },
                layout: { enum: [...SLIDE_LAYOUTS], type: 'string' },
                notes: text('Speaker notes.'),
                subtitle: text('cover, section, closing: line under the title. quote: the source.'),
                title: text('Slide title.'),
              },
              required: ['layout', 'title'],
              type: 'object',
            },
            maxItems: MAX_SLIDES,
            minItems: 1,
            type: 'array',
          },
          theme: { enum: ['light', 'dark'], type: 'string' },
          title: text('File name without the extension.'),
        },
        required: ['title', 'slides'],
        type: 'object',
      },
    },
    {
      description:
        'Read the latest version of a deck: slide and element refs, positions, text, notes, and changes waiting for the user. Call it before every editSlides.',
      name: SlidesApiName.readSlides,
      parameters: {
        additionalProperties: false,
        properties: {
          fileId,
          slides: {
            description: 'Slide numbers to read, counted from 1. Defaults to all.',
            items: { type: 'integer' },
            type: 'array',
          },
        },
        required: ['fileId'],
        type: 'object',
      },
    },
    {
      description:
        'Propose changes to a deck. All edits of one call are checked together; one that fails stops the call and nothing is proposed. The user reviews the change before it reaches the file.',
      name: SlidesApiName.editSlides,
      parameters: {
        additionalProperties: false,
        properties: {
          edits: { items: editSchema, maxItems: MAX_SLIDE_EDITS, minItems: 1, type: 'array' },
          fileId,
          summary: text('One line the user reads before deciding: what changes and why.'),
        },
        required: ['fileId', 'summary', 'edits'],
        type: 'object',
      },
    },
    {
      description: 'List the decks you can edit, those of this conversation first.',
      name: SlidesApiName.listSlides,
      parameters: { additionalProperties: false, properties: {}, type: 'object' },
    },
  ],
  executors: ['server'],
  identifier: SlidesIdentifier,
  meta: {
    avatar: '📊',
    description:
      'Create PowerPoint decks (PPT / .pptx) and edit existing ones, including decks the user uploaded or changed by hand. The user reviews each change in the slides editor. Prefer it over code for making and editing presentations',
    title: 'Slides',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
