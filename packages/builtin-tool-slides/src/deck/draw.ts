import type { LineDraft, ProposalEdit, ShapeSnapshot, TextStyle } from '@betteroffice/pptx';

import type { SlideArrow, SlideEdit, SlideLineDash, SlideLineShape } from './types';

type Stroke = Extract<ProposalEdit, { type: 'setShapeStroke' }>['stroke'];
type Background = Extract<ProposalEdit, { type: 'setSlideBackground' }>['background'];
type Invalid = (message: string) => Error;

const HEX_COLOR = /^#[\da-f]{6}$/i;

const DASHES: Record<SlideLineDash, NonNullable<Stroke['dash']>> = {
  dash: 'dash',
  dashDot: 'dashDot',
  dot: 'sysDot',
  longDash: 'lgDash',
  solid: 'solid',
};

const LINE_SHAPES: Record<SlideLineShape, NonNullable<LineDraft['geometry']>> = {
  arc: 'curvedConnector2',
  corner: 'bentConnector2',
  curve: 'curvedConnector3',
  elbow: 'bentConnector3',
  straight: 'straightConnector1',
};

const ARROWS: SlideArrow[] = ['none', 'triangle', 'arrow', 'stealth', 'diamond', 'oval'];

export const checkColor = (value: string, field: string, invalid: Invalid) => {
  if (!HEX_COLOR.test(value)) throw invalid(`\`${field}\` must be a #rrggbb color.`);
  return value;
};

const inRange = (value: number, low: number, high: number) =>
  Number.isFinite(value) && value >= low && value <= high;

/** Text styling shared by whole elements, found text and the runs of a new text box. */
export const textStyle = (
  edit: Pick<
    SlideEdit,
    | 'bold'
    | 'color'
    | 'fontFamily'
    | 'fontSize'
    | 'italic'
    | 'letterSpacing'
    | 'script'
    | 'strike'
    | 'underline'
  >,
  invalid: Invalid,
): TextStyle => {
  const { bold, color, fontFamily, fontSize, italic, letterSpacing, script, strike, underline } =
    edit;
  if (fontSize !== undefined && !inRange(fontSize, 1, 400)) {
    throw invalid('`fontSize` must be between 1 and 400 points.');
  }
  if (letterSpacing !== undefined && !inRange(letterSpacing, -20, 100)) {
    throw invalid('`letterSpacing` must be between -20 and 100 points.');
  }
  return {
    ...(bold === undefined ? {} : { bold }),
    ...(color ? { color: checkColor(color, 'color', invalid) } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(fontSize === undefined ? {} : { fontSizePt: fontSize }),
    ...(italic === undefined ? {} : { italic }),
    ...(letterSpacing === undefined ? {} : { spacingPt: letterSpacing }),
    ...(script ? { baselinePct: { normal: 0, sub: -25, super: 30 }[script] } : {}),
    ...(strike === undefined ? {} : { strike: strike ? 'sngStrike' : 'noStrike' }),
    ...(underline === undefined ? {} : { underline: underline ? 'sng' : 'none' }),
  };
};

const ARROW_SIZES = { large: 'lg', medium: 'med', small: 'sm' } as const;

const arrow = (
  value: SlideArrow,
  field: string,
  size: SlideEdit['arrowSize'],
  invalid: Invalid,
) => {
  if (!ARROWS.includes(value)) {
    throw invalid(`\`${field}\` must be one of ${ARROWS.join(', ')}.`);
  }
  const side = size && ARROW_SIZES[size];
  return { type: value, ...(side ? { length: side, width: side } : {}) };
};

/** The outline an edit asks for, or undefined when it sets none of it. */
export const strokeOf = (edit: SlideEdit, invalid: Invalid): Stroke | undefined => {
  const { arrowSize, dash, endArrow, startArrow, stroke, strokeWidth } = edit;
  if (stroke === null) return { color: null };
  if (strokeWidth !== undefined && !inRange(strokeWidth, 0.1, 100)) {
    throw invalid('`strokeWidth` must be between 0.1 and 100 points.');
  }
  if (dash && !DASHES[dash]) {
    throw invalid(`\`dash\` must be one of ${Object.keys(DASHES).join(', ')}.`);
  }
  const next: Stroke = {
    ...(stroke ? { color: checkColor(stroke, 'stroke', invalid) } : {}),
    ...(strokeWidth === undefined ? {} : { widthPt: strokeWidth }),
    ...(dash ? { dash: DASHES[dash] } : {}),
    ...(startArrow ? { headEnd: arrow(startArrow, 'startArrow', arrowSize, invalid) } : {}),
    ...(endArrow ? { tailEnd: arrow(endArrow, 'endArrow', arrowSize, invalid) } : {}),
  };
  return Object.keys(next).length > 0 ? next : undefined;
};

export const lineShape = (value: SlideLineShape | undefined, invalid: Invalid) => {
  const shape = LINE_SHAPES[value ?? 'straight'];
  if (!shape) throw invalid(`\`line\` must be one of ${Object.keys(LINE_SHAPES).join(', ')}.`);
  return shape;
};

/**
 * Shape settings as the kernel takes them: fractions of the shape's own range.
 * A corner radius is given in points and depends on the shorter side.
 */
export const adjustmentsOf = (
  edit: Pick<SlideEdit, 'adjust' | 'cornerRadius'>,
  shape: { geometry: string; height: number; width: number },
  toEmu: (points: number) => number,
  invalid: Invalid,
): Record<string, number> | undefined => {
  if (edit.cornerRadius !== undefined) {
    if (shape.geometry !== 'roundRect') {
      throw invalid('`cornerRadius` needs a roundRect: a plain rect cannot be rounded later.');
    }
    if (!inRange(edit.cornerRadius, 0, 10_000)) {
      throw invalid('`cornerRadius` must be 0 or more, in points.');
    }
    const side = Math.min(shape.width, shape.height);
    return { adj: Math.min(0.5, side > 0 ? toEmu(edit.cornerRadius) / side : 0) };
  }
  if (!edit.adjust) return;
  for (const [name, value] of Object.entries(edit.adjust)) {
    if (!inRange(value, 0, 1)) throw invalid(`\`adjust.${name}\` must be between 0 and 1.`);
  }
  return edit.adjust;
};

export const cornerRadius = (
  shape: Pick<ShapeSnapshot, 'adjustValues' | 'geometry' | 'height' | 'width'>,
) =>
  shape.geometry === 'roundRect'
    ? (shape.adjustValues.adj ?? 0.166_67) * Math.min(shape.width, shape.height)
    : undefined;

export const backgroundOf = (edit: SlideEdit, invalid: Invalid): Background => {
  const rgb = (value: string, field: string) => ({
    rgb: checkColor(value, field, invalid).slice(1),
  });
  if (edit.gradient) {
    const { angle = 0, colors } = edit.gradient;
    if (!Array.isArray(colors) || colors.length < 2 || colors.length > 8) {
      throw invalid('`gradient.colors` needs 2 to 8 colors.');
    }
    return {
      gradient: {
        angle,
        stops: colors.map((value, index) => ({
          color: rgb(value, 'gradient.colors'),
          position: Math.round((index / (colors.length - 1)) * 100_000),
        })),
        type: 'linear',
      },
      type: 'gradient',
    };
  }
  if (!edit.fill) throw invalid('`fill` (#rrggbb) or `gradient` is required.');
  return { color: rgb(edit.fill, 'fill'), type: 'solid' };
};
