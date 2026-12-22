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
] as const;

export type SlideEditOp = (typeof SLIDE_EDIT_OPS)[number];

export type SlideTextAlign = 'center' | 'justify' | 'left' | 'right';

/**
 * One agent edit of a PowerPoint file. Targets are the refs `readSlides`
 * prints: a slide is `s<id>` and an element `s<id>/<n>`. They come from ids
 * stored in the file, so they survive saving, reordering and the user's own
 * edits. Lengths are points on the slide (a 16:9 slide is 960 × 540).
 */
export interface SlideEdit {
  /** Slide the new or moved slide goes behind; `"start"` puts it first. */
  after?: string;
  align?: SlideTextAlign;
  bold?: boolean;
  bullets?: boolean;
  cells?: string[];
  /** `#rrggbb`. */
  color?: string;
  /** 1-based table column. */
  column?: number;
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
  fontSize?: number;
  geometry?: string;
  height?: number;
  italic?: boolean;
  op: SlideEditOp;
  position?: 'after' | 'before';
  /** Name for a slide this edit adds; later edits target it with `slide`. */
  ref?: string;
  replace?: string;
  /** 1-based table row. */
  row?: number;
  shape?: string;
  slide?: string;
  text?: string;
  underline?: boolean;
  width?: number;
  x?: number;
  y?: number;
}

export type SlideChangeKind =
  | 'addElement'
  | 'addSlide'
  | 'background'
  | 'deleteElement'
  | 'deleteSlide'
  | 'fill'
  | 'format'
  | 'move'
  | 'moveSlide'
  | 'notes'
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
