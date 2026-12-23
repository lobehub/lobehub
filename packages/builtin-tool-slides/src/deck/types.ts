export type {
  SlideArrow,
  SlideChange,
  SlideChangeKind,
  SlideEdit,
  SlideEditOp,
  SlideLineDash,
  SlideLineShape,
  SlideTextAlign,
  SlideTextRun,
} from '@lobechat/types';
export { SLIDE_EDIT_OPS } from '@lobechat/types';

/** Image bytes for `addImage`, keyed by file id; resolved by the host. */
export type SlideImageMap = Record<string, { base64: string; contentType: string }>;

export type SlideEditErrorCode = 'invalid' | 'stale';

export class SlideEditError extends Error {
  readonly code: SlideEditErrorCode;
  /** 0-based position in the edit list. */
  readonly index: number;

  constructor(code: SlideEditErrorCode, message: string, index: number) {
    super(message);
    this.code = code;
    this.index = index;
    this.name = 'SlideEditError';
  }
}
