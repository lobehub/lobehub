import { describe, expect, it } from 'vitest';

import { resolveComposerHandoff } from './composerHandoff';

describe('resolveComposerHandoff', () => {
  it('clears the draft that was sent from the same conversation', () => {
    expect(resolveComposerHandoff({ editorUnchanged: true, stillHere: true })).toEqual({
      clearEditor: true,
      sendToOrigin: false,
    });
  });

  it('keeps text typed while the send waited', () => {
    expect(resolveComposerHandoff({ editorUnchanged: false, stillHere: true })).toEqual({
      clearEditor: false,
      sendToOrigin: false,
    });
  });

  it('sends to the original conversation and leaves the one now open alone', () => {
    expect(resolveComposerHandoff({ editorUnchanged: true, stillHere: false })).toEqual({
      clearEditor: false,
      sendToOrigin: true,
    });
    expect(resolveComposerHandoff({ editorUnchanged: false, stillHere: false })).toEqual({
      clearEditor: false,
      sendToOrigin: true,
    });
  });
});
