'use client';

import type { IEditor } from '@lobehub/editor';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useState } from 'react';

import {
  type AnchorMatch,
  buildAnchorRange,
  flattenEditorText,
  locateAnchor,
  offsetFromClientPoint,
} from '@/features/PageEditor/DocumentComments/anchor/textAnchor';
import { useEditorBody } from '@/features/PageEditor/DocumentComments/anchor/useEditorBody';

import { clearAnnotationHighlights, paintAnnotationHighlights } from './highlights';
import AnnotationHighlightStyle from './HighlightStyle';
import NoteCard, { NOTE_CARD_WIDTH } from './NoteCard';
import { annotationActions, annotationsOf, useAnnotationStore } from './store';

const EDGE = 12;
const GAP = 8;

interface AnnotationLayerProps {
  documentId: string;
  editor: IEditor;
  /** The positioned scroll container of the body; the note card scrolls with the text in it. */
  scrollRef: RefObject<HTMLElement | null>;
}

/** Marks the annotated runs of the body and opens a run's note on click. */
const AnnotationLayer = ({ documentId, editor, scrollRef }: AnnotationLayerProps) => {
  const { element, revision } = useEditorBody(editor);
  const annotations = useAnnotationStore(annotationsOf(documentId));
  const open = useAnnotationStore((s) =>
    s.open?.documentId === documentId ? s.open.target : null,
  );
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(
    null,
  );

  const resolved = useMemo(() => {
    const flat = flattenEditorText(annotations.length > 0 || open ? element : null);
    // A run the document no longer has keeps its note, which still goes out with its quote.
    const matches = new Map<string, AnchorMatch>();
    for (const { anchor, id } of annotations) {
      const match = locateAnchor(flat, anchor);
      if (match) matches.set(id, match);
    }
    return { flat, matches };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision`: the body's text changed
  }, [annotations, element, open, revision]);

  const openMatch = useMemo(() => {
    if (!open) return null;
    return 'id' in open
      ? (resolved.matches.get(open.id) ?? null)
      : locateAnchor(resolved.flat, open.anchor);
  }, [open, resolved]);

  useEffect(() => {
    paintAnnotationHighlights(resolved.flat, resolved.matches.values(), openMatch);
  }, [openMatch, resolved]);
  useEffect(
    () => () => {
      clearAnnotationHighlights();
      annotationActions.close();
    },
    [documentId],
  );

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !openMatch) {
      setPosition(null);
      return;
    }
    const place = () => {
      const run = [...(buildAnchorRange(resolved.flat, openMatch)?.getClientRects() ?? [])].at(-1);
      if (!run) return;
      const box = scroll.getBoundingClientRect();
      const width = Math.min(NOTE_CARD_WIDTH, scroll.clientWidth - EDGE * 2);
      const left = Math.max(EDGE, Math.min(run.left - box.left, scroll.clientWidth - width - EDGE));
      setPosition({ left, top: run.bottom - box.top + scroll.scrollTop + GAP, width });
    };
    place();
    // Dragging the panel's edge reflows the text.
    const observer = new ResizeObserver(place);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [openMatch, resolved, scrollRef]);

  useEffect(() => {
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      if (!element.contains(event.target as Node)) return;
      // A drag that ends inside a run is a new selection, not a pick.
      if (window.getSelection()?.isCollapsed === false) return;
      const offset = offsetFromClientPoint(element, resolved.flat, event.clientX, event.clientY);
      if (offset === null) return;
      // Of overlapping runs the shortest is the one being pointed at.
      const [hit] = [...resolved.matches]
        .filter(([, match]) => offset >= match.start && offset < match.end)
        .toSorted(([, a], [, b]) => a.end - a.start - (b.end - b.start));
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      annotationActions.open(documentId, { id: hit[0] });
    };
    // The desktop shell opens links from a capture listener on `document`; an annotated link
    // opens its note, so this has to come first.
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [documentId, element, resolved]);

  return (
    <>
      <AnnotationHighlightStyle />
      {open && position && (
        <NoteCard
          documentId={documentId}
          key={'id' in open ? open.id : `${open.anchor.start}:${open.anchor.end}`}
          position={position}
          target={open}
          defaultNote={
            ('id' in open && annotations.find((item) => item.id === open.id)?.note) || ''
          }
        />
      )}
    </>
  );
};

export default AnnotationLayer;
