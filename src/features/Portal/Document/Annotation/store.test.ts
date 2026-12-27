import { beforeEach, describe, expect, it } from 'vitest';

import { annotationActions, annotationsOf, useAnnotationStore } from './store';

const anchor = (quote: string, start = 0) => ({ end: start + quote.length, quote, start });
const saved = (documentId = 'doc-1') => annotationsOf(documentId)(useAnnotationStore.getState());

describe('document annotations', () => {
  beforeEach(() => useAnnotationStore.setState({ annotations: {}, open: null }));

  it('keeps annotations apart by document', () => {
    annotationActions.save('doc-1', { anchor: anchor('两天一晚') }, ' check this ');
    annotationActions.save('doc-2', { anchor: anchor('早市') }, 'why empty?');

    expect(saved().map((item) => item.note)).toEqual(['check this']);
    expect(saved('doc-2').map((item) => item.note)).toEqual(['why empty?']);
  });

  it('adds nothing for an empty note', () => {
    annotationActions.save('doc-1', { anchor: anchor('两天一晚') }, '  ');

    expect(saved()).toEqual([]);
  });

  it('edits an annotation, and removes it once its note is emptied', () => {
    annotationActions.save('doc-1', { anchor: anchor('两天一晚') }, 'first');
    const [{ id }] = saved();

    annotationActions.save('doc-1', { id }, 'second');
    expect(saved()).toMatchObject([{ id, note: 'second' }]);

    annotationActions.save('doc-1', { id }, '');
    expect(useAnnotationStore.getState().annotations).toEqual({});
  });

  it('persists annotations but not the note that is open', () => {
    annotationActions.save('doc-1', { anchor: anchor('两天一晚') }, 'kept');
    annotationActions.open('doc-1', { anchor: anchor('早市') });

    const stored = useAnnotationStore.persist.getOptions().partialize!(
      useAnnotationStore.getState(),
    );
    expect(stored).toEqual({ annotations: { 'doc-1': saved() } });
  });
});
