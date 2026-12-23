export const SLIDE_EDIT_OPS = [
  'replaceText',
  'setText',
  'formatText',
  'moveShape',
  'fillShape',
  'deleteShape',
  'addTextBox',
  'addShape',
  'addImage',
  'addSlide',
  'duplicateSlide',
  'deleteSlide',
  'moveSlide',
  'setNotes',
  'setBackground',
  'insertRow',
  'deleteRow',
  'insertColumn',
  'deleteColumn',
  'strokeShape',
  'adjustShape',
  'orderShape',
  'addLine',
  'setLayout',
] as const;

export type SlideEditOp = (typeof SLIDE_EDIT_OPS)[number];

export type SlideTextAlign = 'center' | 'justify' | 'left' | 'right';

export type SlideArrow = 'arrow' | 'diamond' | 'none' | 'oval' | 'stealth' | 'triangle';

export type SlideLineDash = 'dash' | 'dashDot' | 'dot' | 'longDash' | 'solid';

export type SlideLineShape = 'arc' | 'corner' | 'curve' | 'elbow' | 'straight';

export interface SlideTextStyle {
  bold?: boolean;
  /** `#rrggbb`. */
  color?: string;
  fontFamily?: string;
  fontSize?: number;
  italic?: boolean;
  /** Extra space between characters, in points. */
  letterSpacing?: number;
  script?: 'normal' | 'sub' | 'super';
  strike?: boolean;
  underline?: boolean;
}

/** A piece of a new text box with its own look; `\n` starts a paragraph. */
export interface SlideTextRun extends SlideTextStyle {
  text: string;
}

/**
 * One agent edit of a PowerPoint file. Targets are the refs `readSlides`
 * prints: a slide is `s<id>` and an element `s<id>/<n>`. They come from ids
 * stored in the file, so they survive saving, reordering and the user's own
 * edits. Lengths are points on the slide (a 16:9 slide is 960 × 540).
 */
export interface SlideEdit extends SlideTextStyle {
  /** Shape settings by name, each a fraction from 0 to 1. */
  adjust?: Record<string, number>;
  /** Slide the new or moved slide goes behind; `"start"` puts it first. */
  after?: string;
  align?: SlideTextAlign;
  arrowSize?: 'large' | 'medium' | 'small';
  bullets?: boolean;
  cells?: string[];
  /** 1-based table column. */
  column?: number;
  cornerRadius?: number;
  dash?: SlideLineDash;
  endArrow?: SlideArrow;
  /**
   * What the target looked like when the agent wrote the edit. Set by the
   * server, never by the model: a mismatch means somebody changed the target
   * since, and the edit must not overwrite that.
   */
  expect?: string;
  fileId?: string;
  /** `#rrggbb`, or null for none. */
  fill?: string | null;
  find?: string;
  geometry?: string;
  gradient?: { angle?: number; colors: string[] };
  height?: number;
  /** Part path of a layout in the file, as `readSlides` lists it. */
  layout?: string;
  line?: SlideLineShape;
  op: SlideEditOp;
  order?: 'back' | 'backward' | 'forward' | 'front';
  position?: 'after' | 'before';
  /** Name for a slide or element this edit adds, for later edits of the same call. */
  ref?: string;
  replace?: string;
  /** 1-based table row. */
  row?: number;
  runs?: SlideTextRun[];
  shape?: string;
  slide?: string;
  startArrow?: SlideArrow;
  /** `#rrggbb`, or null for none. */
  stroke?: string | null;
  strokeWidth?: number;
  text?: string;
  width?: number;
  x?: number;
  /** End of a line; `x` and `y` are its start. */
  x2?: number;
  y?: number;
  y2?: number;
}

export type SlideChangeKind =
  | 'addElement'
  | 'addSlide'
  | 'adjust'
  | 'background'
  | 'deleteElement'
  | 'deleteSlide'
  | 'fill'
  | 'format'
  | 'layout'
  | 'move'
  | 'moveSlide'
  | 'notes'
  | 'order'
  | 'stroke'
  | 'table'
  | 'text';

/** One line of the before/after list the user reviews. */
export interface SlideChange {
  after?: string;
  before?: string;
  kind: SlideChangeKind;
  /** Slide number when the edit was compiled; null for a slide the edits add. */
  slide: number | null;
  /** What is changed, when `after` describes a setting instead of its content. */
  target?: string;
}

export type SlidesProposalStatus = 'accepted' | 'pending' | 'rejected';

/** Agent edits waiting for the user, or a short record of what they decided. */
export interface SlidesProposal {
  agentId?: string | null;
  changes: SlideChange[];
  createdAt: string;
  /** Emptied once decided: only the summary is kept for the agent. */
  edits: SlideEdit[];
  id: string;
  resolvedAt?: string;
  status: SlidesProposalStatus;
  summary: string;
}

export interface SlidesWorkMetadata {
  proposals?: SlidesProposal[];
  /**
   * Files an editing session saved and then replaced within the same version.
   * They are gone from storage, but messages and open tabs may still name them.
   */
  replacedFileIds?: string[];
}

/** Larger decks are refused: the kernel holds the whole file in memory. */
export const MAX_SLIDES_FILE_BYTES = 50 * 1024 * 1024;

export interface SlidesProposalDecision {
  accepted?: string[];
  rejected?: string[];
}
