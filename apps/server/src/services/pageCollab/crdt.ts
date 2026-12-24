import { type PageCollabCrdt, pageCollabCrdtOf } from '@lobechat/const';
import type { HeadlessEditor } from '@lobehub/editor/headless';
import * as Y from 'yjs';

import { withHeadlessEditorLock } from '@/server/services/agentDocuments/headlessEditor';

import type { SerializedEditor } from './editorData';
import { openPageFork, PAGE_META_KEY, projectPageState, readPageTitle } from './fork';
import { DEFAULT_ROOM_CAP_BYTES } from './roomBytes';
import type { PageDraft } from './session';

export type { PageCollabCrdt } from '@lobechat/const';

/**
 * The CRDT a stored page's room runs on: Loro once the page moved
 * (`metadata.collabCrdt`), else the Yjs room a client released before Loro may hold.
 */
export const pageCrdtOf = (row: { metadata?: unknown } | null | undefined): PageCollabCrdt =>
  pageCollabCrdtOf(row?.metadata);

/** A detached copy of a room, edited through a headless editor, in either CRDT. */
export interface RoomFork extends PageDraft {
  /** The room's version (state vector or version vector) when the fork read it. */
  readonly baseVersion: Uint8Array;
  /** This fork's own edits, as one update for the room. */
  diff: () => Uint8Array;
  editor: HeadlessEditor;
  /** The first state of a room: what a seed hands it. */
  encodeSeed: () => Uint8Array;
  /** The whole room as this fork holds it. */
  encodeState: () => Uint8Array;
  hasChanges: () => boolean;
  readTitle: () => string | undefined;
  setTitle: (title: string) => void;
}

export interface RoomProjection {
  editorData: unknown;
  /** Whether someone emptied the body, as opposed to it never reaching the room. */
  erasedBody: () => boolean;
  /** The room holds blocks the binding did not export: projecting would erase them. */
  lostBlocks: boolean;
  markdown: string;
  title?: string;
  /** The room's version, recorded so a conditional write can tell the room moved on. */
  version: Uint8Array;
}

export interface PageRoomCrdt {
  /**
   * The largest room a body write still loads, below the gateway's near-full
   * line for this CRDT (Yjs 2.5 MiB; Loro 7 MiB on the key projection path).
   */
  readonly bodyWriteMaxBytes: number;
  /**
   * A room's first state, from the stored body and title. Loro builds it on a
   * disposable worker thread, so the memory it takes leaves with the thread.
   */
  buildSeed: (
    editorData: SerializedEditor,
    title?: string | null,
    options?: { bodyBytes?: number },
  ) => Promise<Uint8Array>;
  readonly kind: PageCollabCrdt;
  openFork: (
    state: Uint8Array | undefined,
    bootstrapFrom?: SerializedEditor | null,
    options?: { commitMessage?: string },
  ) => Promise<RoomFork>;
  /** Reads a room state back as a page; Loro reads it on a disposable worker thread. */
  project: (state: Uint8Array) => Promise<RoomProjection>;
  /**
   * The size past which the gateway refuses everyone a room of this CRDT, so the
   * room must never be loaded on a request thread; none for Yjs, whose body
   * writes stop at {@link bodyWriteMaxBytes} first.
   */
  readonly roomCapBytes?: number;
  /** Whether a recorded room version is the version this room was read at. */
  sameVersion: (recorded: Uint8Array, read: Uint8Array) => Promise<boolean>;
  /** The version a room state is at, without loading it into a document. */
  versionOf: (state: Uint8Array) => Promise<Uint8Array>;
}

const yjsRoomCrdt: PageRoomCrdt = {
  bodyWriteMaxBytes: 2.5 * 1024 * 1024,
  buildSeed: (editorData, title) =>
    withHeadlessEditorLock(async () => {
      const seed = await openPageFork(undefined, editorData);
      try {
        if (title) seed.doc.getMap(PAGE_META_KEY).set('title', title);
        return Y.encodeStateAsUpdate(seed.doc);
      } finally {
        seed.destroy();
      }
    }),
  kind: 'yjs',
  openFork: async (state, bootstrapFrom) => {
    const fork = await openPageFork(state, bootstrapFrom);
    return {
      get baseVersion() {
        return state && state.length > 0
          ? Y.encodeStateVectorFromUpdate(state)
          : Y.encodeStateVector(new Y.Doc());
      },
      destroy: fork.destroy,
      diff: fork.diff,
      editor: fork.editor,
      encodeSeed: () => Y.encodeStateAsUpdate(fork.doc),
      encodeState: () => Y.encodeStateAsUpdate(fork.doc),
      hasChanges: fork.hasChanges,
      readTitle: () => readPageTitle(fork.doc),
      setTitle: (title) => fork.doc.getMap(PAGE_META_KEY).set('title', title),
      stableIds: fork.stableIds,
    };
  },
  project: async (state) => {
    const projected = await withHeadlessEditorLock(() => projectPageState(state));
    return {
      ...projected,
      erasedBody: () => projected.erasedBody,
      version: Y.encodeStateVectorFromUpdate(state),
    };
  },
  sameVersion: async (recorded, read) => {
    try {
      const a = Y.decodeStateVector(recorded);
      const b = Y.decodeStateVector(read);
      return a.size === b.size && [...b].every(([client, clock]) => a.get(client) === clock);
    } catch {
      // Not a Yjs state vector: recorded while the page was on Loro.
      return false;
    }
  },
  versionOf: async (state) => Y.encodeStateVectorFromUpdate(state),
};

// Loaded on first use: loro-crdt instantiates its WebAssembly when imported.
const loadLoro = () => import('./loroFork');
const loadLoroRunner = () => import('./loroRoomWorker');

const loroRoomCrdt: PageRoomCrdt = {
  bodyWriteMaxBytes: 7 * 1024 * 1024,
  buildSeed: async (editorData, title, options) => {
    const { runLoroRoomJob } = await loadLoroRunner();
    return (await runLoroRoomJob({ editorData, kind: 'loroSeed', title }, options)).update;
  },
  kind: 'loro',
  openFork: async (state, bootstrapFrom, options) =>
    (await loadLoro()).openLoroPageFork(state, bootstrapFrom, options),
  project: async (state) => {
    const { runLoroRoomJob } = await loadLoroRunner();
    const {
      erasedBody,
      threadId: _threadId,
      ...projected
    } = await runLoroRoomJob({
      kind: 'loroProject',
      state,
    });
    return { ...projected, erasedBody: () => erasedBody };
  },
  roomCapBytes: DEFAULT_ROOM_CAP_BYTES,
  sameVersion: async (recorded, read) => (await loadLoro()).sameLoroVersion(recorded, read),
  versionOf: async (state) => (await loadLoro()).readLoroStateVersion(state),
};

export const roomCrdtOf = (kind: PageCollabCrdt): PageRoomCrdt =>
  kind === 'loro' ? loroRoomCrdt : yjsRoomCrdt;
