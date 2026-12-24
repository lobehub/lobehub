'use client';

import type { DocumentSizeInfo } from '@lobechat/types';
import type { IEditor } from '@lobehub/editor';
import type { EditorState as LobehubEditorState } from '@lobehub/editor/react';
import { toast } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { t } from 'i18next';

import { EMPTY_EDITOR_STATE } from '@/libs/editor/constants';
import { isValidEditorData } from '@/libs/editor/isValidEditorData';
import { documentService } from '@/services/document';
import type { StoreSetter } from '@/store/types';
import { composeSkillMarkdown, parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';
import { setNamespace } from '@/utils/storeDebug';

import { PAGE_SYNC_WAIT_MS, waitForPageSynced } from '../../collabRegistry';
import type { DocumentStore } from '../../store';
import { documentDetailResource } from '../document/projection';
import type { DocumentFormatFields } from './contentFormat';
import { hasDocumentFormatFields, resolveDocumentContentFormat } from './contentFormat';
import type { EditorContentState } from './initialState';
import type { DocumentDispatch } from './reducer';
import { documentReducer, isSameDocumentMap } from './reducer';
import { type DocumentSizeRefusal, getSizeLimitRefusal, notifySizeLimitRefused } from './sizeLimit';
import {
  type DebounceTiming,
  estimateBodyBytes,
  estimateSyncCostMs,
  getAutoSaveTiming,
  getDeferredSyncTiming,
} from './syncTiming';

const n = setNamespace('document/editor');

/**
 * Metadata passed in at save time (not stored in editor state)
 */
export interface SaveMetadata {
  emoji?: string;
  title?: string;
}

export interface SaveExecutionOptions {
  /** Persist title/emoji without reading, writing or acknowledging the editor body. */
  metadataOnly?: boolean;
  restoreFromHistoryId?: string;
  saveSource?: 'autosave' | 'manual' | 'restore' | 'system' | 'llm_call';
}

export interface RemoteDocumentRow extends DocumentFormatFields {
  content?: string | null;
  editorData?: unknown;
  /** The stored body's size, as the server measured it for this read. */
  size?: DocumentSizeInfo;
  updatedAt: Date | string;
}

export type ReconcileResult = 'unchanged' | 'rebased' | 'adopted';

/**
 * How a save may recover from a version CONFLICT once the store has reconciled
 * the latest row: `body` replays a content save over an unchanged body base;
 * `metadata` replays a title / emoji-only save when nobody else touched the
 * meta it was built from (`base`, the cached row; without one it never replays).
 */
type ConflictRetry =
  | { kind: 'body' }
  | {
      base?: { metadata?: unknown; title?: string | null };
      kind: 'metadata';
      /** The request renames the page; one without a title cannot overwrite a rename. */
      sendsTitle: boolean;
    };

type Setter = StoreSetter<DocumentStore>;
export const createEditorSlice = (set: Setter, get: () => DocumentStore, _api?: unknown) =>
  new EditorActionImpl(set, get, _api);

export class EditorActionImpl {
  readonly #get: () => DocumentStore;
  readonly #set: Setter;
  readonly #inflightSaves = new Map<string, Promise<void>>();
  /** Document whose body each editor instance was last loaded with. */
  readonly #editorDocumentIds = new WeakMap<IEditor, string>();
  /**
   * Editors holding edits the store has not read yet, by document. A keystroke
   * only records this; the body is read (`#syncFromEditor`) once the user
   * pauses, or before anything reads or replaces the stored body.
   */
  readonly #aheadEditors = new Map<string, IEditor>();
  /** Deferred reads of an editor that is ahead, for pages that do not autosave it. */
  readonly #syncTimers = new Map<string, { first: number; timer: ReturnType<typeof setTimeout> }>();
  /** Duration of the last read of each document's editor (exports + dirty check). */
  readonly #syncCostMs = new Map<string, number>();
  /** How long exporting the loaded body as JSON took, for estimates before the first save. */
  readonly #loadExportMs = new Map<string, number>();
  /** Documents whose edits are read soon after each keystroke (`setEagerEditorSync`). */
  readonly #eagerSync = new Set<string>();
  /** Size and duration of the last body save of each document. */
  readonly #saveStats = new Map<string, { bytes: number; durationMs: number }>();
  /**
   * The body each editor was last loaded with or read into the store. A store
   * body that is still this object is the editor's own, so a version bump of
   * our own save does not need to export the editor to tell it apart from a
   * remote body.
   */
  readonly #editorBodies = new WeakMap<IEditor, unknown>();

  constructor(set: Setter, get: () => DocumentStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  private getPersistedMarkdown = (documentId: string | undefined, markdown: string): string => {
    if (!documentId) return markdown;

    const doc = this.#get().documents[documentId];
    if (doc?.contentFormat !== 'skillMarkdown') return markdown;

    return composeSkillMarkdown(doc.skillFrontmatter, markdown);
  };

  getEditorContent = (): { editorData: any; markdown: string } | null => {
    const { activeDocumentId, editor } = this.#get();
    if (!editor) return null;

    try {
      const markdown = (editor.getDocument('markdown') as unknown as string) || '';
      const editorData = editor.getDocument('json');
      return { editorData, markdown: this.getPersistedMarkdown(activeDocumentId, markdown) };
    } catch (error) {
      console.error('[DocumentStore] Failed to get editor content:', error);
      return null;
    }
  };

  /**
   * Read the editor into the store when it holds edits the store has not read
   * yet (`markEditorChanged`). Everything that reads or replaces the stored
   * body runs this first: saves, conflict reconciliation, loading a body into
   * the editor, a document switch or unmount, the collab hand-over and agent
   * edits.
   */
  flushEditorSync = (documentId?: string, options: { triggerAutoSave?: boolean } = {}): void => {
    const id = documentId || this.#get().activeDocumentId;
    if (!id) return;

    this.#clearSyncTimer(id);
    const editor = this.#aheadEditors.get(id);
    if (!editor) return;

    this.#syncFromEditor(id, editor, { triggerAutoSave: options.triggerAutoSave ?? true });
  };

  /** The editor holds edits of `documentId` the store has not read yet. */
  isEditorAhead = (documentId: string): boolean => this.#aheadEditors.has(documentId);

  /**
   * The stored body of `documentId` is the one `editor` was last loaded with
   * or read into the store, so the editor holds it (or is ahead of it).
   */
  isStoreBodyFromEditor = (documentId: string, editor: IEditor): boolean => {
    const doc = this.#get().documents[documentId];
    return (
      !!doc &&
      this.#editorDocumentIds.get(editor) === documentId &&
      this.#editorBodies.has(editor) &&
      this.#editorBodies.get(editor) === doc.editorData
    );
  };

  /**
   * How long the autosave of `documentId` waits, from what its last save sent
   * and took (or the stored Markdown length before the first one).
   */
  getAutoSaveTiming = (documentId: string): DebounceTiming => {
    const stats = this.#saveStats.get(documentId);
    if (stats) return getAutoSaveTiming(stats);

    const markdownLength = this.#get().documents[documentId]?.content?.length ?? 0;
    return getAutoSaveTiming({
      bytes: estimateBodyBytes(markdownLength, this.#loadExportMs.get(documentId)),
      durationMs: 0,
    });
  };

  #clearSyncTimer = (id: string): void => {
    const pending = this.#syncTimers.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#syncTimers.delete(id);
  };

  #dropAhead = (id: string): void => {
    this.#clearSyncTimer(id);
    this.#aheadEditors.delete(id);
  };

  /**
   * Forget the unread edits of a document whose state is being dropped without
   * saving (a scope reset): they belong to the previous identity.
   */
  discardEditorSync = (documentId: string): void => {
    this.#dropAhead(documentId);
    for (const map of [this.#syncCostMs, this.#loadExportMs, this.#saveStats])
      map.delete(documentId);
    this.#eagerSync.delete(documentId);
  };

  /**
   * Read a document's edits shortly after each keystroke instead of only when
   * it saves: while the edit lock is degraded, the local recovery draft is
   * written from the store and must follow the typing.
   */
  setEagerEditorSync = (documentId: string, eager: boolean): void => {
    if (!eager) {
      this.#eagerSync.delete(documentId);
      return;
    }
    this.#eagerSync.add(documentId);
    this.flushEditorSync(documentId);
  };

  #scheduleSync = (id: string): void => {
    const markdownLength = this.#get().documents[id]?.content?.length ?? 0;
    const { maxWait, wait } = getDeferredSyncTiming(
      this.#syncCostMs.get(id) ?? estimateSyncCostMs(markdownLength),
    );
    const now = Date.now();
    const pending = this.#syncTimers.get(id);
    const first = pending?.first ?? now;
    if (pending) clearTimeout(pending.timer);

    const delay = Math.max(0, Math.min(wait, first + maxWait - now));
    const timer = setTimeout(() => {
      this.#syncTimers.delete(id);
      this.flushEditorSync(id);
    }, delay);
    this.#syncTimers.set(id, { first, timer });
  };

  private syncEditorContent = (
    documentId?: string,
    options: { triggerAutoSave?: boolean } = {},
  ): boolean => {
    const { editor, activeDocumentId } = this.#get();
    const id = documentId || activeDocumentId;
    if (!id) return false;

    // An editor that is ahead still holds this document's body even after the
    // store moved on to another document (a switch flushes it on the way out).
    const ahead = this.#aheadEditors.get(id);
    if (ahead) return this.#syncFromEditor(id, ahead, options);

    if (!editor || id !== activeDocumentId) return false;
    return this.#syncFromEditor(id, editor, options);
  };

  #syncFromEditor = (
    id: string,
    editor: IEditor,
    options: { triggerAutoSave?: boolean } = {},
  ): boolean => {
    const { documents, internal_dispatchDocument } = this.#get();
    // A document switch moves `activeDocumentId` before the editor in the store
    // holds the new body (each canvas mount creates its own editor, and the store
    // keeps the previous one until it updates). Reading it now would write the
    // previous document's body into this one.
    const loadedDocumentId = this.#editorDocumentIds.get(editor);
    if (loadedDocumentId !== undefined && loadedDocumentId !== id) return false;

    this.#clearSyncTimer(id);
    if (this.#aheadEditors.get(id) === editor) this.#aheadEditors.delete(id);

    const doc = documents[id];
    if (!doc || doc.contentFormat === 'html') return false;

    try {
      const startedAt = performance.now();
      const editorMarkdown = (editor.getDocument('markdown') as unknown as string) || '';
      const markdown = this.getPersistedMarkdown(id, editorMarkdown);
      const editorData = editor.getDocument('json');
      this.#editorBodies.set(editor, editorData);

      if (doc.collab) {
        this.#syncCostMs.set(id, performance.now() - startedAt);
        // The room persists the body on its own and reports its size, so a
        // refusal stays until the server says the page is stored again.
        internal_dispatchDocument(
          {
            id,
            type: 'updateDocument',
            value: {
              content: markdown,
              editorData,
              isDirty: false,
              lastSavedContent: markdown,
              lastSavedEditorData: editorData,
            },
          },
          'handleContentChange/collab',
        );
        return false;
      }

      const markdownChanged = markdown !== doc.lastSavedContent;
      const editorDataChanged = !isEqual(editorData, doc.lastSavedEditorData);
      // The editor state determines its markdown, so an unchanged tree under the
      // same frontmatter is the loaded body without comparing markdown text.
      const isLoadedBody =
        !!doc.loadedBody &&
        doc.loadedBody.skillFrontmatter === doc.skillFrontmatter &&
        isEqual(editorData, doc.loadedBody.editorData);
      const contentChanged = !isLoadedBody && (markdownChanged || editorDataChanged);
      this.#syncCostMs.set(id, performance.now() - startedAt);

      internal_dispatchDocument(
        {
          id,
          type: 'updateDocument',
          value: { content: markdown, editorData, isDirty: contentChanged },
        },
        'handleContentChange',
      );

      // Only trigger auto-save if content actually changed AND autoSave is enabled
      if (options.triggerAutoSave !== false && contentChanged && doc.autoSave !== false) {
        this.#get().triggerDebouncedSave(id);
      }

      return contentChanged;
    } catch (error) {
      console.error('[DocumentStore] Failed to update content:', error);
      return false;
    }
  };

  commitEditorMutation = async (
    documentId?: string,
    options?: SaveExecutionOptions,
  ): Promise<void> => {
    const id = documentId || this.#get().activeDocumentId;
    if (!id) return;

    this.syncEditorContent(id, { triggerAutoSave: false });
    await this.performSave(id, undefined, options);
  };

  /** Read the active editor into the store now and autosave what changed. */
  handleContentChange = (): void => {
    this.syncEditorContent(undefined, { triggerAutoSave: true });
  };

  /**
   * The active editor changed. Runs on every keystroke, so it never reads the
   * body: exporting a long page as JSON and Markdown and comparing it with the
   * saved one costs seconds. It only notes that the editor is ahead of the
   * store, marks the page dirty and schedules the read: the autosave reads it
   * first (`performSave`), and pages that do not autosave read it once the user
   * pauses. An update that left the tree as it was is found out by that read,
   * which clears the dirty flag again without saving.
   */
  markEditorChanged = (): void => {
    const { activeDocumentId: id, documents, editor, internal_dispatchDocument } = this.#get();
    if (!editor || !id) return;
    // The editor still holds another document's body (see `#syncFromEditor`).
    const loadedDocumentId = this.#editorDocumentIds.get(editor);
    if (loadedDocumentId !== undefined && loadedDocumentId !== id) return;

    const doc = documents[id];
    if (!doc || doc.contentFormat === 'html') return;

    this.#aheadEditors.set(id, editor);
    // A room persists the body itself; its page is never dirty here.
    if (!doc.collab && !doc.isDirty) {
      internal_dispatchDocument(
        { id, type: 'updateDocument', value: { isDirty: true } },
        n('markEditorChanged'),
      );
    }

    if (!doc.collab && doc.autoSave !== false) {
      this.#get().triggerDebouncedSave(id);
      if (!this.#eagerSync.has(id)) return;
    }
    this.#scheduleSync(id);
  };

  updateSkillFrontmatter = (documentId: string, frontmatter: string): boolean => {
    const { activeDocumentId, documents, editor, internal_dispatchDocument } = this.#get();
    const doc = documents[documentId];

    if (!doc || doc.contentFormat !== 'skillMarkdown') return false;

    try {
      const isActiveDocument = activeDocumentId === documentId;
      const body =
        isActiveDocument && editor
          ? (editor.getDocument('markdown') as unknown as string) || ''
          : parseSkillMarkdownFrontmatter(doc.content).body;
      const editorData = isActiveDocument && editor ? editor.getDocument('json') : doc.editorData;
      const content = composeSkillMarkdown(frontmatter, body);
      const contentChanged = content !== doc.lastSavedContent;
      // The body was just read from the editor.
      if (isActiveDocument && editor) {
        this.#dropAhead(documentId);
        this.#editorBodies.set(editor, editorData);
      }
      const editorDataChanged = !isEqual(editorData, doc.lastSavedEditorData);

      internal_dispatchDocument(
        {
          id: documentId,
          type: 'updateDocument',
          value: {
            content,
            editorData,
            isDirty: contentChanged || editorDataChanged,
            skillFrontmatter: frontmatter,
          },
        },
        'updateSkillFrontmatter',
      );

      return true;
    } catch (error) {
      console.error('[DocumentStore] Failed to update SKILL.md frontmatter:', error);
      return false;
    }
  };

  internal_dispatchDocument = (payload: DocumentDispatch, action?: string): void => {
    const { documents } = this.#get();
    const nextDocuments = documentReducer(documents, payload);

    // A removed document takes its unread edits with it (a scope reset drops the
    // previous identity's documents without saving them).
    if (payload.type === 'deleteDocument') this.discardEditorSync(payload.id);
    // Compares references only: a deep compare walks the whole body of every
    // document, a multi-megabyte tree on a long page.
    if (isSameDocumentMap(documents, nextDocuments)) return;

    this.#set(
      { documents: nextDocuments },
      false,
      action ?? n(`dispatchDocument/${payload.type}`, { id: payload.id }),
    );
  };

  setDocumentCollab = (documentId: string, collab: boolean): void => {
    const { documents, internal_dispatchDocument } = this.#get();
    if (!documents[documentId] || documents[documentId].collab === collab) return;

    // The edits typed so far belong to the mode they were typed in.
    this.flushEditorSync(documentId, { triggerAutoSave: !collab });
    if (collab) this.#get().cancelDebouncedSave(documentId);
    internal_dispatchDocument(
      { id: documentId, type: 'updateDocument', value: { collab, isDirty: false } },
      n('setDocumentCollab'),
    );
  };

  /**
   * An agent command starts editing the stored page: save what the user typed
   * so the agent reads it, and hold the page read-only until the command ends.
   */
  beginAgentEdit = (documentId: string): void => {
    const doc = this.#get().documents[documentId];
    if (!doc) return;

    this.#get().internal_dispatchDocument(
      {
        id: documentId,
        type: 'updateDocument',
        value: { agentEditing: (doc.agentEditing ?? 0) + 1 },
      },
      n('beginAgentEdit'),
    );
    if (doc.isDirty) void this.#get().performSave(documentId);
  };

  /** One agent command ended; `all` releases the page when the whole run is over. */
  endAgentEdit = (documentId: string, options?: { all?: boolean }): void => {
    const doc = this.#get().documents[documentId];
    if (!doc?.agentEditing) return;

    this.#get().internal_dispatchDocument(
      {
        id: documentId,
        type: 'updateDocument',
        value: { agentEditing: options?.all ? 0 : doc.agentEditing - 1 },
      },
      n('endAgentEdit'),
    );
  };

  /**
   * Saves the page as a version the user asked for (the save hotkey, accepting
   * AI suggestions). A room page persists through its room, which
   * `performSave` skips, so the server records the room's state once this
   * client's pending updates reached it.
   */
  saveVersion = async (documentId: string): Promise<void> => {
    if (!this.#get().documents[documentId]?.collab) {
      return this.#get().performSave(documentId, undefined, { saveSource: 'manual' });
    }

    await waitForPageSynced(documentId, PAGE_SYNC_WAIT_MS);
    try {
      await documentService.snapshotPageVersion(documentId, 'manual');
      // The version stored the room's page, which may still be over the limit when it did not grow.
      this.#get().clearSizeLimitRefusal(documentId);
    } catch (error) {
      const refusal = getSizeLimitRefusal(error);
      if (!refusal) throw error;
      this.#get().setSizeLimitRefusal(documentId, refusal);
      notifySizeLimitRefused(refusal);
    }
  };

  /**
   * Records the body's size the server reported outside a save: a room relays
   * the size of its page's last projection.
   */
  setDocumentSize = (documentId: string, size: DocumentSizeInfo): void => {
    if (!this.#get().documents[documentId]) return;
    this.#get().internal_dispatchDocument(
      { id: documentId, type: 'updateDocument', value: { size } },
      n('setDocumentSize'),
    );
  };

  /**
   * The server stored a room page it had refused for its size. A page already
   * over the limit is stored once it does not grow, so only the server can
   * tell.
   */
  clearSizeLimitRefusal = (documentId: string): void => {
    if (!this.#get().documents[documentId]?.sizeLimitError) return;
    this.#get().internal_dispatchDocument(
      {
        id: documentId,
        type: 'updateDocument',
        value: { saveStatus: 'saved', sizeLimitError: undefined },
      },
      n('clearSizeLimitRefusal'),
    );
  };

  /**
   * Marks a room page as refused for the plan's per-page size limit: the
   * stored page stays at its last accepted version until the page is
   * shortened.
   */
  setSizeLimitRefusal = (documentId: string, refusal: DocumentSizeRefusal): void => {
    if (!this.#get().documents[documentId]) return;
    this.#get().internal_dispatchDocument(
      {
        id: documentId,
        type: 'updateDocument',
        value: { saveStatus: 'failed', sizeLimitError: refusal },
      },
      n('setSizeLimitRefusal'),
    );
  };

  /**
   * Restores a history version into the page. A room page restores on the
   * server, which merges it into the room for everyone; applying it here as
   * well would insert it into the room a second time.
   */
  restoreVersion = async (
    documentId: string,
    version: { editorData: unknown; historyId: string },
  ): Promise<void> => {
    // The restore replaces the body: the store reads what the editor holds first.
    this.flushEditorSync(documentId, { triggerAutoSave: false });
    const { documents, editor, markDirty, performSave } = this.#get();

    if (documents[documentId]?.collab) {
      await documentService.updateDocument({
        editorData: JSON.stringify(version.editorData),
        id: documentId,
        restoreFromHistoryId: version.historyId,
        saveSource: 'restore',
      });
      return;
    }

    editor?.setDocument('json', JSON.stringify(version.editorData));
    markDirty(documentId);
    await performSave(documentId, undefined, {
      restoreFromHistoryId: version.historyId,
      saveSource: 'restore',
    });
  };

  markDirty = (documentId: string): void => {
    const { documents, internal_dispatchDocument } = this.#get();
    if (!documents[documentId]) return;

    internal_dispatchDocument({ id: documentId, type: 'updateDocument', value: { isDirty: true } });
  };

  reconcileRemote = (documentId: string, row: RemoteDocumentRow): ReconcileResult => {
    // The row is compared with, and may replace, the stored body: read the
    // editor into it first so an unread edit is neither missed nor overwritten
    // unseen.
    this.flushEditorSync(documentId);
    const { documents, internal_dispatchDocument } = this.#get();
    const doc = documents[documentId];
    if (!doc) return 'unchanged';

    const updatedAt = row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt);
    if (doc.lastUpdatedTime && updatedAt.getTime() <= doc.lastUpdatedTime.getTime()) {
      return 'unchanged';
    }

    // The live room owns the body; a projected row can lag behind it.
    if (doc.collab) {
      internal_dispatchDocument(
        { id: documentId, type: 'updateDocument', value: { lastUpdatedTime: updatedAt } },
        n('reconcileRemote/collab'),
      );
      return 'rebased';
    }

    const content = row.content ?? '';
    const editorData = isValidEditorData(row.editorData) ? row.editorData : null;
    const sameBody =
      content === (doc.lastSavedContent ?? '') &&
      isEqual(editorData, doc.lastSavedEditorData ?? null);
    // A remote write can change the type alone (`lh doc edit --file-type`): the
    // HTML guards and the SKILL.md frontmatter split must follow the new type.
    const contentFormat = hasDocumentFormatFields(row)
      ? resolveDocumentContentFormat(row)
      : doc.contentFormat;
    const formatChanged = contentFormat !== doc.contentFormat;
    const skillFrontmatter =
      contentFormat === 'skillMarkdown'
        ? parseSkillMarkdownFrontmatter(content).frontmatter
        : undefined;
    // Another writer's save: the size notice follows what the server measured.
    const size = row.size ? { size: row.size } : {};

    if (sameBody) {
      internal_dispatchDocument(
        {
          id: documentId,
          type: 'updateDocument',
          value: {
            lastUpdatedTime: updatedAt,
            ...size,
            ...(formatChanged ? { contentFormat, skillFrontmatter } : {}),
          },
        },
        n('reconcileRemote/rebased'),
      );
      return 'rebased';
    }

    this.#get().cancelDebouncedSave(documentId);
    internal_dispatchDocument(
      {
        id: documentId,
        type: 'updateDocument',
        value: {
          content,
          contentFormat,
          editorData,
          ...(contentFormat === 'skillMarkdown' || formatChanged ? { skillFrontmatter } : {}),
          isDirty: false,
          lastSavedContent: content,
          lastSavedEditorData: editorData,
          lastUpdatedTime: updatedAt,
          // The editor reloads the adopted body and records it again.
          loadedBody: undefined,
          ...size,
          // The refused body was replaced by the remote one.
          sizeLimitError: undefined,
          saveBlockedByLock: false,
          saveStatus: 'saved',
        },
      },
      n('reconcileRemote/adopted'),
    );
    return 'adopted';
  };

  /**
   * Hydrate the document owned by this canvas. A child's initialization effect can
   * run before the parent's activeDocumentId update, so the global selection is
   * not a reliable identity for the body being mounted.
   */
  onEditorInit = async (editor: IEditor, documentId: string): Promise<void> => {
    if (!editor) return;

    // Loading replaces what the editor holds. Read unread edits into their own
    // document first: the one this editor still shows (a document switch), and
    // this one (a reload of the same page must load what the user typed, not
    // the body from before it).
    const heldDocumentId = this.#editorDocumentIds.get(editor);
    if (heldDocumentId && heldDocumentId !== documentId) this.flushEditorSync(heldDocumentId);
    this.flushEditorSync(documentId);

    const doc = this.#get().documents[documentId];

    if (!doc || doc.contentFormat === 'html') return;

    this.#loadDocumentIntoEditor(editor, doc);
    this.#editorDocumentIds.set(editor, documentId);
    this.#editorBodies.set(editor, doc.editorData);
    if (!doc.isDirty) this.#adoptLoadedBody(editor, documentId);
  };

  /**
   * Record the body the editor just loaded as unedited. Loading is not
   * byte-stable: markdown is parsed into a fresh tree with new node ids, and the
   * editor's own markdown need not match the stored text. A page an agent or
   * the CLI wrote has no editorData at all, so without this the load itself
   * reads as an edit — opening the page marks it dirty, autosaves it and holds
   * navigation behind a "Saving…" toast although the user changed nothing.
   *
   * Only the tree is recorded. Its markdown export costs more than the load
   * itself on a long, deeply nested page and would run inside the route switch;
   * `content` keeps the stored markdown, which is this body.
   *
   * `lastSaved*` keeps the server's body: conflict reconciliation compares
   * remote rows against it, and a normalized copy there would make a remote
   * title-only change look like a body change and discard local edits.
   */
  #adoptLoadedBody = (editor: IEditor, documentId: string): void => {
    try {
      const startedAt = performance.now();
      const editorData = editor.getDocument('json');
      this.#loadExportMs.set(documentId, performance.now() - startedAt);
      if (!isValidEditorData(editorData)) return;
      this.#editorBodies.set(editor, editorData);

      // An unlocked load's own change event may have queued an autosave of this body.
      this.#get().cancelDebouncedSave(documentId);
      this.#get().internal_dispatchDocument(
        {
          id: documentId,
          type: 'updateDocument',
          value: {
            editorData,
            isDirty: false,
            loadedBody: {
              editorData,
              skillFrontmatter: this.#get().documents[documentId]?.skillFrontmatter,
            },
          },
        },
        'adoptLoadedBody',
      );
    } catch (error) {
      console.error('[DocumentStore] Failed to read the loaded body:', error);
    }
  };

  #loadDocumentIntoEditor = (editor: IEditor, doc: EditorContentState): void => {
    // Check if editorData is valid and non-empty
    const editorDataRoot = (doc.editorData as { root?: { children?: unknown[] } } | null)?.root;
    // A childless root (empty-parse shell) throws Lexical error #38 on hydration;
    // treat it as no editor data so the markdown/empty fallbacks below take over.
    // Only the targeted Lexical shell shape (root node present with an empty
    // children array) is rejected — legacy non-Lexical payloads without a root
    // node (e.g. { type: 'doc', content: [] }) keep loading via setDocument('json').
    const isEmptyParseShell =
      !!editorDataRoot &&
      Array.isArray(editorDataRoot.children) &&
      editorDataRoot.children.length === 0;
    const hasValidEditorData =
      doc.editorData &&
      typeof doc.editorData === 'object' &&
      Object.keys(doc.editorData).length > 0 &&
      !isEmptyParseShell;

    // SKILL.md frontmatter is metadata, not editable document body. Keep it out of the rich
    // Markdown editor because `---` fences are otherwise parsed as Markdown dividers/headings,
    // then stitch the same YAML back into the persisted content during save.
    if (doc.contentFormat === 'skillMarkdown') {
      if (hasValidEditorData) {
        try {
          editor.setDocument('json', doc.editorData, { keepId: true });
          return;
        } catch {
          console.warn(
            '[DocumentStore] Failed to load SKILL.md editorData, falling back to markdown',
          );
        }
      }

      try {
        editor.setDocument('markdown', parseSkillMarkdownFrontmatter(doc.content).body);
        this.#set({ editor });
      } catch (err) {
        console.error('[DocumentStore] Failed to load SKILL.md content:', err);
      }

      return;
    }

    // Set content from document state
    if (hasValidEditorData) {
      try {
        editor.setDocument('json', doc.editorData, { keepId: true });
        return;
      } catch {
        // Fallback to markdown if JSON fails
        console.warn('[DocumentStore] Failed to load editorData, falling back to markdown');
      }
    }

    try {
      if (doc.content?.trim()) {
        editor.setDocument('markdown', doc.content);
      } else {
        editor.setDocument('json', JSON.stringify(EMPTY_EDITOR_STATE));
      }
    } catch (err) {
      console.error('[DocumentStore] Failed to load markdown content:', err);
    }

    this.#set({ editor });
  };

  /**
   * A body save sends what the editor holds. The editor is read once: not
   * again when the store already holds its body (loaded into it, or read from
   * it since the last edit).
   */
  #readEditorBeforeSave = (id: string): void => {
    if (this.#aheadEditors.has(id)) {
      this.flushEditorSync(id, { triggerAutoSave: false });
      return;
    }
    const { activeDocumentId, editor } = this.#get();
    if (!editor || id !== activeDocumentId || this.isStoreBodyFromEditor(id, editor)) return;
    this.#syncFromEditor(id, editor, { triggerAutoSave: false });
  };

  getPendingSave = (documentId: string): Promise<void> | undefined =>
    this.#inflightSaves.get(documentId);

  performSave = async (
    documentId?: string,
    metadata?: SaveMetadata,
    options?: SaveExecutionOptions,
  ): Promise<void> => {
    const id = documentId || this.#get().activeDocumentId;
    if (!id) return;

    if (!options?.metadataOnly) this.#readEditorBeforeSave(id);
    const previous = this.#inflightSaves.get(id) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(() => this.#runSave(id, metadata, options));
    this.#inflightSaves.set(id, run);
    try {
      await run;
    } finally {
      if (this.#inflightSaves.get(id) === run) this.#inflightSaves.delete(id);
    }
  };

  #runSave = async (
    id: string,
    metadata?: SaveMetadata,
    options?: SaveExecutionOptions,
  ): Promise<void> => {
    // Capture the identity before the request: the detail replica must not be
    // refreshed under a new account / workspace if one switches mid-save.
    const scope = documentDetailResource.scope.get();
    const { documents, internal_dispatchDocument } = this.#get();
    const doc = documents[id];
    if (!doc) return;

    const hasEmojiChange = metadata !== undefined && 'emoji' in metadata;
    const hasMetadataChanges = hasEmojiChange || metadata?.title !== undefined;
    const savedMetadata = hasEmojiChange
      ? Object.fromEntries(
          Object.entries({
            ...this.#get().documentDetailMap[id]?.document?.metadata,
            emoji: metadata?.emoji,
          }).filter(([, value]) => value !== undefined),
        )
      : undefined;
    // An HTML page's body is never edited here, and a room page's body persists
    // through its room: only their title / emoji save.
    const metadataOnly =
      options?.metadataOnly === true || doc.contentFormat === 'html' || !!doc.collab;
    if (metadataOnly && !hasMetadataChanges) return;

    // Skip save if neither document content nor metadata changed
    if (!doc.isDirty && !hasMetadataChanges) return;

    // Update save status
    internal_dispatchDocument({ id, type: 'updateDocument', value: { saveStatus: 'saving' } });

    try {
      const currentContent = doc.content ?? '';
      const currentEditorData = doc.editorData;

      if (!metadataOnly && !isValidEditorData(currentEditorData)) {
        console.warn('[DocumentStore] Refusing to save invalid editorData:', currentEditorData);
        internal_dispatchDocument({ id, type: 'updateDocument', value: { saveStatus: 'idle' } });
        return;
      }

      // Preserve diff nodes (pending review) through the save path.
      // Normalization only happens when the user explicitly clicks Accept/Reject
      // in DiffAllToolbar, which mutates editor state before calling performSave.
      // Serialized once: a conflict retry resends the same body.
      const startedAt = performance.now();
      const serializedEditorData = metadataOnly ? undefined : JSON.stringify(currentEditorData);
      const requestSave = (expectedUpdatedAt?: Date) =>
        documentService.updateDocument({
          ...(!metadataOnly ? { content: currentContent, editorData: serializedEditorData } : {}),
          ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
          id,
          lockOwnerId: doc.lockOwnerId,
          metadata: savedMetadata,
          restoreFromHistoryId: options?.restoreFromHistoryId,
          saveSource: options?.saveSource,
          title: metadata?.title,
        });

      // A title / emoji-only save sends no body, so a version moved by a body
      // write (another session, or this page's own room projection) cannot be
      // clobbered by replaying it — only a concurrent meta change could.
      const cachedMeta = this.#get().documentDetailMap[id]?.document;
      let conflictRetry: ConflictRetry | undefined;
      if (!options?.restoreFromHistoryId) {
        if (!hasMetadataChanges) conflictRetry = { kind: 'body' };
        else if (metadataOnly)
          conflictRetry = {
            base: cachedMeta
              ? { metadata: cachedMeta.metadata, title: cachedMeta.title }
              : undefined,
            kind: 'metadata',
            sendsTitle: metadata?.title !== undefined,
          };
      }

      let result: Awaited<ReturnType<typeof requestSave>>;
      try {
        result = await requestSave(doc.lastUpdatedTime ?? undefined);
      } catch (error) {
        result = await this.retrySaveAfterReconcile(id, doc, error, requestSave, conflictRetry);
      }

      if (serializedEditorData !== undefined) {
        // The next autosave waits in proportion to what this one sent and took.
        this.#saveStats.set(id, {
          bytes: serializedEditorData.length + currentContent.length,
          durationMs: performance.now() - startedAt,
        });
      }

      // Old servers omit updatedAt. Keep the known token; conflict reconciliation
      // refreshes it on the next save without trusting the history-only savedAt.
      const savedAt = result.updatedAt ? new Date(result.updatedAt) : undefined;
      const current = this.#get().documents[id];
      if (savedAt && current?.lastUpdatedTime && savedAt < current.lastUpdatedTime) {
        internal_dispatchDocument({ id, type: 'updateDocument', value: { saveStatus: 'saved' } });
        return;
      }

      internal_dispatchDocument({
        id,
        type: 'updateDocument',
        value: {
          // A metadata response cannot acknowledge body edits that it never sent.
          ...(!metadataOnly
            ? {
                // Edits typed while the body was on its way may not be read yet.
                isDirty:
                  this.#aheadEditors.has(id) ||
                  current?.content !== currentContent ||
                  !isEqual(current?.editorData, currentEditorData),
                lastSavedContent: currentContent,
                // Stored bodies are never mutated (see the reducer), so the
                // sent tree is the baseline as it is: cloning a long page's
                // tree costs hundreds of milliseconds on every save.
                lastSavedEditorData: currentEditorData,
                // The saved body is now the editor's own serialization.
                loadedBody: undefined,
                // Only a saved body clears a body refused for its size.
                sizeLimitError: undefined,
              }
            : {}),
          ...(savedAt ? { lastUpdatedTime: savedAt } : {}),
          // Old servers omit it; the size notice then keeps what it knew.
          ...(result.size ? { size: result.size } : {}),
          saveBlockedByLock: false,
          // A title save does not save a body still refused for its size.
          saveStatus: metadataOnly && current?.sizeLimitError ? 'failed' : 'saved',
        },
      });

      // The server now holds this body. Mirror it into the detail replica: its
      // IndexedDB row is what a reload paints before the network answers, so
      // leaving the pre-edit body there would render stale content — and keep
      // rendering it when the confirming read is slow or fails.
      const cachedDetail = this.#get().documentDetailMap[id]?.document;
      // A read that landed while this save was in flight may already hold a
      // newer writer's revision; mirroring this save over it would regress it.
      const cachedIsNewer =
        !!savedAt &&
        !!cachedDetail?.updatedAt &&
        new Date(cachedDetail.updatedAt).getTime() > savedAt.getTime();
      if (cachedDetail && !cachedIsNewer) {
        this.#get().internal_adoptDocumentDetail(
          id,
          {
            ...cachedDetail,
            ...(!metadataOnly ? { content: currentContent, editorData: currentEditorData } : {}),
            // Mirror the metadata this save wrote, exactly as the server applies
            // it (`title` also renames `filename`; `metadata` is replaced). A
            // stale title / emoji here would be republished by the next body
            // save and painted by a reload whose confirming read fails.
            ...(metadata?.title !== undefined
              ? { filename: metadata.title, title: metadata.title }
              : {}),
            ...(savedMetadata ? { metadata: savedMetadata } : {}),
            updatedAt: savedAt ?? cachedDetail.updatedAt,
          },
          scope,
        );
      }

      if (!metadataOnly && this.#get().documents[id]?.isDirty && doc.autoSave !== false) {
        this.#get().triggerDebouncedSave(id);
      }
    } catch (error) {
      // The plan's per-document size limit refused this body. Keep it dirty
      // and surface a persistent banner instead of a toast on every autosave; no
      // debounced retry, since the same body would be refused again until the
      // user shortens it (the next edit schedules the next attempt).
      const sizeLimitError = getSizeLimitRefusal(error);
      if (sizeLimitError) {
        internal_dispatchDocument({
          id,
          type: 'updateDocument',
          value: { saveStatus: 'failed', sizeLimitError },
        });
        if (options?.saveSource === 'manual') notifySizeLimitRefused(sizeLimitError);
        if (hasMetadataChanges) throw error;
        return;
      }

      const errorCode = (error as { data?: { code?: string } })?.data?.code;
      const conflicted = errorCode === 'CONFLICT';
      // A view-level workspace member has no edit right on this document
      // (FORBIDDEN). Tell the user instead of silently dropping the edit.
      if (errorCode === 'FORBIDDEN') {
        toast.error(t('permission.saveNoEditPermission', { ns: 'setting' }));
      }
      if (!conflicted) console.error('[DocumentStore] Failed to save:', error);
      const live = this.#get().documents[id];
      const lockBlocked = conflicted && !!live?.lockOwnerId;
      const adoptedRemote = conflicted && !lockBlocked && live?.isDirty === false;
      internal_dispatchDocument({
        id,
        type: 'updateDocument',
        // A refused title / emoji has no autosave to re-arm, and the body lock
        // never gates it: `idle` would read as "Latest version loaded" over a
        // rename that never reached the server.
        value: metadataOnly
          ? { saveStatus: 'failed' }
          : {
              saveBlockedByLock: lockBlocked || undefined,
              saveStatus: adoptedRemote ? 'saved' : 'idle',
            },
      });
      if (conflicted && !lockBlocked && live?.isDirty && live.autoSave !== false) {
        this.#get().triggerDebouncedSave(id);
      }
      if (hasMetadataChanges) throw error;
    }
  };

  private retrySaveAfterReconcile = async <T>(
    id: string,
    baseDoc: {
      lastSavedContent?: string;
      lastSavedEditorData?: unknown;
      lockOwnerId?: string;
    },
    error: unknown,
    requestSave: (expectedUpdatedAt?: Date) => Promise<T>,
    retry: ConflictRetry | undefined,
  ): Promise<T> => {
    const errorCode = (error as { data?: { code?: string } })?.data?.code;
    if (errorCode !== 'CONFLICT') throw error;

    // Capture the identity BEFORE the request, like the sync and prefetch paths.
    // An account / workspace switch while the read is in flight must not
    // reconcile the previous identity's row into the new identity's editor
    // state, nor persist it into the new scope's replica partition.
    const scope = documentDetailResource.scope.get();

    let latest: Awaited<ReturnType<typeof documentService.getDocumentById>>;
    try {
      latest = await documentService.getDocumentById(id);
    } catch {
      throw error;
    }
    if (!latest?.updatedAt) throw error;
    // The identity moved on while we were fetching: this reconciliation is stale.
    if (scope !== documentDetailResource.scope.get()) throw error;

    const outcome = this.reconcileRemote(id, latest);
    if (outcome === 'adopted') {
      // Feed the adopted row back into the detail replica so the next sync
      // reconciles against it instead of re-adopting a stale server read.
      this.#get().internal_adoptDocumentDetail(id, latest, scope);
    }
    if (!retry) throw error;

    if (retry.kind === 'metadata') {
      // The request carries no body, so whatever moved the version (a body
      // write — for a room page, its own projection) is not overwritten, and
      // the body lock does not gate it. Only a concurrent title / emoji change
      // would be: replay just when the meta still matches the base it was built
      // from (`savedMetadata` replaces the whole object). Without a cached
      // base there is nothing to compare, so a collaborator's change cannot be
      // ruled out: keep the conflict.
      const { base, sendsTitle } = retry;
      const metaUnchanged =
        !!base &&
        (!sendsTitle || (latest.title ?? null) === (base.title ?? null)) &&
        isEqual(latest.metadata ?? null, base.metadata ?? null);
      if (!metaUnchanged) throw error;
      return await requestSave(latest.updatedAt);
    }

    if (outcome === 'adopted') throw error;

    // `baseDoc` is the store snapshot this request was built from; an
    // overlapping newer save from this tab may have moved the live base since,
    // in which case replaying this payload would roll that save back.
    const live = this.#get().documents[id];
    const sameBase =
      (live?.lastSavedContent ?? '') === (baseDoc.lastSavedContent ?? '') &&
      isEqual(live?.lastSavedEditorData ?? null, baseDoc.lastSavedEditorData ?? null);
    if (!sameBase) throw error;

    const { lockOwnerId } = baseDoc;
    if (lockOwnerId) {
      let lockedByOther: boolean;
      try {
        ({ lockedByOther } = await documentService.acquireDocumentLock(id, lockOwnerId));
      } catch {
        throw error;
      }
      if (lockedByOther) throw error;
    }

    try {
      return await requestSave(latest.updatedAt);
    } catch (retryError) {
      // The reclaim above transferred the lease to this session for a retry
      // that then failed. Keeping the stolen lease would make the lock
      // recovery read this tab as the legitimate holder and clear the save
      // block over a stale editor — release it so the lease goes back to
      // whoever is actually editing.
      if (lockOwnerId) void documentService.releaseDocumentLock(id, lockOwnerId).catch(() => {});
      throw retryError;
    }
  };

  setEditorState = (editorState: LobehubEditorState | undefined): void => {
    this.#set({ editorState }, false, n('setEditorState'));
  };

  /**
   * Clear the "save rejected by another member's lock" flag.
   *
   * `saveBlockedByLock` is set on a CONFLICT save and otherwise only cleared by a
   * *successful* save — but a blocked editor is read-only, so it can never reach
   * that success path on its own. Once the lock is no longer held by someone else
   * (we hold it, or it's free), the block is stale and must be dropped, or the
   * user stays stuck read-only behind a banner naming the current holder (which
   * may now be themselves). Called by the lock driver on that transition.
   */
  clearSaveBlockedByLock = (id: string): void => {
    const { documents, internal_dispatchDocument } = this.#get();
    if (!documents[id]?.saveBlockedByLock) return;
    internal_dispatchDocument({ id, type: 'updateDocument', value: { saveBlockedByLock: false } });
  };
}

export type EditorAction = Pick<EditorActionImpl, keyof EditorActionImpl>;
