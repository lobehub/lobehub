import type { SlideChange, SlideEdit } from './deck/types';

export type { SlideChange, SlideEdit, SlideEditOp } from './deck/types';

export const SlidesIdentifier = 'lobe-slides';

export const SlidesApiName = {
  createSlides: 'createSlides',
  editSlides: 'editSlides',
  listSlides: 'listSlides',
  readSlides: 'readSlides',
} as const;

export type SlidesApiNameType = (typeof SlidesApiName)[keyof typeof SlidesApiName];

export const MAX_SLIDES = 40;
export const MAX_SLIDE_ITEMS = 8;
export const MAX_SLIDE_EDITS = 100;

export const SLIDE_LAYOUTS = [
  'cover',
  'section',
  'bullets',
  'cards',
  'metrics',
  'timeline',
  'quote',
  'closing',
] as const;

export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

export interface SlideItem {
  text?: string;
  title?: string;
  /** Big figure on a `metrics` slide, e.g. "+23%". */
  value?: string;
}

export interface SlideSpec {
  items?: SlideItem[];
  layout: SlideLayout;
  notes?: string;
  subtitle?: string;
  title: string;
}

export interface CreateSlidesParams {
  /** `#rrggbb`. */
  accentColor?: string;
  slides: SlideSpec[];
  theme?: 'dark' | 'light';
  title: string;
}

export interface EditSlidesParams {
  edits: SlideEdit[];
  fileId: string;
  /** One line telling the user what the changes do and why. */
  summary: string;
}

export interface ReadSlidesParams {
  fileId: string;
  /** 1-based slide numbers; every slide when omitted. */
  slides?: number[];
}

export interface SlidesSummary {
  fileId: string;
  title: string;
  updatedAt: string;
  version: number;
}

export interface SlidesWriteState {
  /** The edits were saved as a new version instead of waiting for the user. */
  applied?: boolean;
  changes?: SlideChange[];
  fileId: string;
  proposalId?: string;
  slideCount?: number;
  summary?: string;
  title?: string;
  version?: number;
}

export type SlidesToolErrorCode =
  'conflict' | 'forbidden' | 'invalid_input' | 'not_found' | 'stale' | 'unavailable';

export interface SlidesToolErrorState {
  error: { code: SlidesToolErrorCode | 'unknown'; message: string };
}
