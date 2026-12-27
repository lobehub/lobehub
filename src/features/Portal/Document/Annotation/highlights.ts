import { setRegistry } from '@/features/PageEditor/DocumentComments/anchor/highlights';
import {
  type AnchorMatch,
  buildAnchorRange,
  type FlattenedText,
} from '@/features/PageEditor/DocumentComments/anchor/textAnchor';

/** CSS Custom Highlight registry names; `active` is the run whose note is open. */
export const ANNOTATION_HIGHLIGHT = {
  active: 'lobe-document-annotation-active',
  all: 'lobe-document-annotation',
} as const;

export const clearAnnotationHighlights = () => {
  for (const name of Object.values(ANNOTATION_HIGHLIGHT)) setRegistry(name, [], 0);
};

/** Marks runs the way document comments do: highlight ranges, so the document is not edited. */
export const paintAnnotationHighlights = (
  flat: FlattenedText,
  matches: Iterable<AnchorMatch>,
  active: AnchorMatch | null,
) => {
  const ranges = [...matches].flatMap((match) => buildAnchorRange(flat, match) ?? []);
  const activeRange = active && buildAnchorRange(flat, active);
  setRegistry(ANNOTATION_HIGHLIGHT.all, ranges, 1);
  setRegistry(ANNOTATION_HIGHLIGHT.active, activeRange ? [activeRange] : [], 2);
};
