import { TableObserver } from '@lexical/table';

// On the prototype rather than in this module, so a re-evaluated module (HMR,
// a second bundle chunk) does not wrap `trackTable` twice.
const INSTALLED = Symbol.for('lobehub.editor.tableObserverTeardownFix');

type MarkedPrototype = TableObserver & { [INSTALLED]?: true };

/**
 * Backports facebook/lexical#9074 (released in 0.50.0) onto the `@lexical/table`
 * 0.42.0 that `@lobehub/editor` pins. Remove once the editor ships lexical >= 0.50.
 *
 * `TableObserver.trackTable()` watches the table element with a MutationObserver
 * that nothing ever disconnects. Once the table node has left the editor (the
 * document was re-hydrated with new content, the table was deleted, the editor
 * was torn down), any later mutation of the detached `<table>` still runs the
 * callback, whose `$lookup()` throws Lexical #231 ("Expected table node") or
 * #232 ("Expected to find TableElement in DOM"). It throws from a
 * MutationObserver microtask, so neither the editor's `onError` nor an error
 * boundary sees it: it lands in Sentry as an uncaught error (LOBEHUB-CLOUD-34).
 *
 * The observer is a local of `trackTable`, so it is captured while that method
 * constructs it, then:
 * - disconnected together with the TableObserver's other listeners (the
 *   upstream fix; `disconnect()` also drops records already queued), and
 * - its callback is skipped once the table node has no DOM in this editor, for
 *   records delivered before the teardown reaches `removeListeners()`.
 */
export const installTableObserverTeardownFix = (): void => {
  const prototype = TableObserver.prototype as MarkedPrototype;
  if (prototype[INSTALLED] || typeof MutationObserver === 'undefined') return;
  prototype[INSTALLED] = true;

  const trackTable = prototype.trackTable;

  prototype.trackTable = function (this: TableObserver) {
    const { editor, tableNodeKey } = this;
    const NativeMutationObserver = globalThis.MutationObserver;
    let tracking: MutationObserver | undefined;

    // Called with `new` by `trackTable`; returning an object makes it the result.
    function TrackingMutationObserver(callback: MutationCallback) {
      const observer = new NativeMutationObserver((records, self) => {
        if (editor.getElementByKey(tableNodeKey) === null) return;
        callback(records, self);
      });
      tracking ??= observer;
      return observer;
    }

    globalThis.MutationObserver = TrackingMutationObserver as unknown as typeof MutationObserver;
    try {
      trackTable.call(this);
    } finally {
      globalThis.MutationObserver = NativeMutationObserver;
    }

    if (tracking) {
      const observer = tracking;
      this.listenersToRemove.add(() => observer.disconnect());
    }
  };
};
