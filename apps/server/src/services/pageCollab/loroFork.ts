import type { HeadlessEditor } from '@lobehub/editor/headless';
import { decodeImportBlobMeta, LoroDoc, type TreeID, VersionVector } from 'loro-crdt';

import { createDocumentHeadlessEditor } from '@/server/services/agentDocuments/headlessEditor';

import type { SerializedEditor } from './editorData';
import { ILoroService, LoroPlugin, ReadOnlyPlugin } from './editorLoro';
import { liteXMLIdOf, PAGE_META_KEY } from './fork';
import type { PageDraft } from './session';

/** The LoroTree the lobe-editor binding keeps the page in. */
const TREE_NAME = 'lexical';
const META_CONTAINER = `cid:root-${PAGE_META_KEY}:Map`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

export interface LoroPageFork extends PageDraft {
  /** The room's version vector (encoded) when the fork read it. */
  readonly baseVersion: Uint8Array;
  /** This fork's edits since it read the room, as one Loro update. */
  diff: () => Uint8Array;
  doc: LoroDoc;
  editor: HeadlessEditor;
  /**
   * The first state of a room: a shallow snapshot. A full snapshot of a fresh doc
   * stores every text twice (state and history), and the room's cap counts bytes.
   */
  encodeSeed: () => Uint8Array;
  /** The whole room as this fork holds it, as a Loro snapshot. */
  encodeState: () => Uint8Array;
  hasChanges: () => boolean;
  readTitle: () => string | undefined;
  setTitle: (title: string) => void;
}

export interface LoroForkOptions {
  /**
   * Message on every commit of this fork. `agent:` marks agent writes, which
   * clients show as such for a while after they arrive.
   */
  commitMessage?: string;
}

// A TreeID is `counter@peer` with a 64-bit peer; LiteXML ids stay word characters.
const stableIdOf = (treeId: TreeID) => {
  const [counter, peer] = treeId.split('@');
  return `${BigInt(peer).toString(36)}_${Number(counter).toString(36)}`;
};

/**
 * A detached copy of a Loro room, edited through a headless editor; only the
 * resulting update reaches the room, as with the Yjs fork. The room's state is
 * imported before the editor binds: a doc that is empty when the plugin binds
 * gets a root of its own, and importing the room after that leaves two.
 */
export const openLoroPageFork = async (
  state: Uint8Array | undefined,
  bootstrapFrom?: SerializedEditor | null,
  { commitMessage }: LoroForkOptions = {},
): Promise<LoroPageFork> => {
  const doc = new LoroDoc();
  if (state && state.length > 0) doc.import(state);
  const base = doc.oplogVersion();
  const baseVersion = base.encode();

  const editor = createDocumentHeadlessEditor({
    // Nobody types into a fork, so it needs no trailing paragraph (see the Yjs fork); it is
    // read-only before the plugin pulls the room.
    additionalPlugins: [
      ReadOnlyPlugin,
      [LoroPlugin, { commitMessage, doc, id: 'page', undo: false }],
    ],
  });
  if (bootstrapFrom) editor.hydrateEditorData(bootstrapFrom, { keepId: true });
  await settle();

  const commit = () => doc.commit(commitMessage ? { message: commitMessage } : undefined);

  return {
    baseVersion,
    destroy: () => editor.destroy(),
    diff: () => {
      commit();
      return doc.export({ from: base, mode: 'update' });
    },
    doc,
    editor,
    encodeSeed: () => {
      commit();
      return doc.export({ frontiers: doc.oplogFrontiers(), mode: 'shallow-snapshot' });
    },
    encodeState: () => {
      commit();
      return doc.export({ mode: 'snapshot' });
    },
    hasChanges: () => {
      commit();
      return doc.oplogVersion().compare(base) !== 0;
    },
    readTitle: () => readLoroPageTitle(doc),
    setTitle: (title) => {
      doc.getMap(PAGE_META_KEY).set('title', title);
      commit();
    },
    stableIds: () => collectStableIds(editor),
  };
};

// LiteXML id → an id from the node's TreeID, the same in every fork of the room.
const collectStableIds = (editor: HeadlessEditor) => {
  const ids = new Map<string, string>();
  const service = editor.kernel.requireService(ILoroService) as {
    getTreeId: (key: string) => TreeID | undefined;
  } | null;
  if (!service) return ids;

  const lexical = editor.kernel.getLexicalEditor();
  const keys = lexical ? [...lexical.getEditorState()._nodeMap.keys()] : [];
  for (const key of keys) {
    const treeId = service.getTreeId(key);
    if (treeId) ids.set(liteXMLIdOf(key), stableIdOf(treeId));
  }
  return ids;
};

const readLoroPageTitle = (doc: LoroDoc) => {
  const title = doc.getMap(PAGE_META_KEY).get('title');
  return typeof title === 'string' ? title : undefined;
};

// Top-level blocks in the room's tree, whether or not the binding read them back.
const countRoomBlocks = (doc: LoroDoc) =>
  doc
    .getTree(TREE_NAME)
    .roots()
    .reduce((total, root) => total + (root.children()?.length ?? 0), 0);

// A body someone emptied leaves deletions outside the meta map; a room whose
// body never arrived has none. A shallow room (its seed, or a trim) keeps only the
// history after its shallow root; a trim only runs on a projected room, so the
// stored page already shows what was deleted before it.
const hasErasedBody = (state: Uint8Array) => {
  const doc = LoroDoc.fromSnapshot(state);
  try {
    const from = doc.isShallow() ? doc.shallowSinceVV() : new VersionVector(null);
    const { changes } = doc.exportJsonUpdates(from, doc.oplogVersion());
    return changes.some((change) =>
      change.ops.some((op) => op.container !== META_CONTAINER && op.content.type === 'delete'),
    );
  } finally {
    doc.free();
  }
};

/**
 * The version (encoded version vector) a room state ends at, read from its header
 * without importing it: no document is built, whatever the size of the state.
 */
export const readLoroStateVersion = (state: Uint8Array) =>
  decodeImportBlobMeta(state, false).partialEndVersionVector.encode();

/** Whether two encoded version vectors name the same version; false for anything else. */
export const sameLoroVersion = (recorded: Uint8Array, read: Uint8Array) => {
  try {
    return VersionVector.decode(recorded).compare(VersionVector.decode(read)) === 0;
  } catch {
    // Not a Loro version vector: recorded while the page was on Yjs.
    return false;
  }
};

export const projectLoroPageState = async (state: Uint8Array) => {
  const fork = await openLoroPageFork(state);
  try {
    const exported = fork.editor.export();
    const exportedBlocks =
      (exported.editorData as SerializedEditor | undefined)?.root?.children?.length ?? 0;
    return {
      ...exported,
      // Reading the whole history is costly; only an empty projection needs it.
      erasedBody: () => hasErasedBody(state),
      lostBlocks: exportedBlocks === 0 && countRoomBlocks(fork.doc) > 0,
      title: fork.readTitle(),
      version: fork.baseVersion,
    };
  } finally {
    fork.destroy();
  }
};
