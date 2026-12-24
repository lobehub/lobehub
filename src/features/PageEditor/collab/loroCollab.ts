import type { LoroAwareness } from '@lobehub/editor/loro';
import type { ReactLoroPlugin } from '@lobehub/editor/loro/react';
import type { decodeImportBlobMeta, LoroDoc } from 'loro-crdt';
import { useEffect, useState } from 'react';

/** What a page room needs from Loro; the WebAssembly loads with it, only for the page editor. */
export interface LoroCollab {
  decodeImportBlobMeta: typeof decodeImportBlobMeta;
  LoroAwareness: typeof LoroAwareness;
  LoroDoc: typeof LoroDoc;
  ReactLoroPlugin: typeof ReactLoroPlugin;
}

let loaded: LoroCollab | undefined;
let loading: Promise<LoroCollab> | undefined;

export const loadLoroCollab = (): Promise<LoroCollab> => {
  loading ??= Promise.all([
    import('loro-crdt'),
    import('@lobehub/editor/loro'),
    import('@lobehub/editor/loro/react'),
  ]).then(
    ([crdt, loro, react]) =>
      (loaded = {
        decodeImportBlobMeta: crdt.decodeImportBlobMeta,
        LoroAwareness: loro.LoroAwareness,
        LoroDoc: crdt.LoroDoc,
        ReactLoroPlugin: react.ReactLoroPlugin,
      }),
    (error: unknown) => {
      // A failed chunk load may succeed on the next page open.
      loading = undefined;
      throw error;
    },
  );
  return loading;
};

/** The loaded module, or undefined until {@link loadLoroCollab} resolved. */
export const getLoroCollab = () => loaded;

export type LoroCollabStatus = 'failed' | 'idle' | 'loading' | 'ready';

/**
 * Loads Loro when a page joins a room. The editor waits for it: a page that
 * mounted without its binding and got one later would keep a second, unbound
 * kernel. A failed load leaves the page on the stored body, which saves through
 * the server; the server writes it into the room.
 */
export const useLoroCollab = (needed: boolean): LoroCollabStatus => {
  const [status, setStatus] = useState<LoroCollabStatus>(() => (loaded ? 'ready' : 'idle'));

  useEffect(() => {
    if (!needed || loaded) return;
    let live = true;
    setStatus('loading');
    loadLoroCollab().then(
      () => live && setStatus('ready'),
      (error: unknown) => {
        console.error('[page-collab] Loro failed to load', error);
        if (live) setStatus('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [needed]);

  if (!needed) return 'idle';
  return loaded ? 'ready' : status === 'idle' ? 'loading' : status;
};
