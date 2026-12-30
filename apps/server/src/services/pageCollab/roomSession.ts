import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { DocumentService } from '@/server/services/document';
import type { DocumentHistorySaveSource } from '@/server/services/document/types';
import {
  assertDocumentWriteWithinSizeLimit,
  documentBodyBytes,
  getDocumentSizeLimitErrorData,
} from '@/server/services/document/writeLimit';
import { redisService } from '@/server/services/redis';

import { pageCrdtOf, type PageRoomCrdt, roomCrdtOf, type RoomFork } from './crdt';
import { editorDataFromRow } from './editorData';
import { movePageToLoro } from './migrate';
import { persistPageState } from './persist';
import {
  createPageRoomClient,
  type PageRoomClient,
  PageRoomConflictError,
  type PageRoomState,
  PageRoomTooLargeError,
} from './roomClient';
import { emptyEditorData } from './seed';
import {
  historyAttributionOf,
  type PageSession,
  type PageSessions,
  type PageWriter,
} from './session';

const log = debug('lobe-server:page-collab:room');

/**
 * The largest Yjs room a body write still loads (a Loro room has its own line,
 * `PageRoomCrdt.bodyWriteMaxBytes`). The agent gateway refuses an update
 * that takes a room past `ROOM_SIZE_CAP` (3 MiB), and loading a room this size
 * into the headless editor, then exporting, aligning and diffing the whole page,
 * blocks the event loop for seconds, only for the gateway to refuse the result.
 * This is the gateway's own near-full line (`ROOM_NEAR_FULL`, 2.5 MiB): the gateway
 * counts up to 512 KiB of not-yet-compacted log on top of the state read here, so
 * past it even a small edit may already be over the cap. A small edit that would
 * still have fit is refused too; the page already shows itself as near full.
 */
export const ROOM_BODY_WRITE_MAX_BYTES = 2.5 * 1024 * 1024;

export interface OpenLiveSessionOptions {
  /** Refuses a room too full to take a body before loading it into the editor. */
  writesBody?: boolean;
}

export interface RoomPageSession extends PageSession {
  /** Stores the room's current state as a version, edited or not. */
  persistAs: (saveSource: DocumentHistorySaveSource) => Promise<void>;
  /**
   * Stores the room as this session read it, the way the room's own projection
   * does: an autosave of whatever its collaborators typed, attributed to nobody.
   */
  projectAsRead: () => Promise<void>;
  /** Whether a recorded room version is the version this session read. */
  readAtVersion: (recorded: Uint8Array) => Promise<boolean>;
  /** The room's server-write sequence when read; absent from a gateway without conditional writes. */
  readonly serverWriteSeq?: number;
  /** Size of the room state this session read, in bytes. */
  readonly stateBytes: number;
  /** The room's version (Yjs state vector, Loro version vector) as this session read it. */
  readonly stateVector: Uint8Array;
}

export class PageCollabUnavailableError extends Error {
  constructor() {
    super('Page collaboration requires the agent gateway');
    this.name = 'PageCollabUnavailableError';
  }
}

/** Edits a collaborative page as one more collaborator of its live room. */
export class RoomPageSessions implements PageSessions {
  private readonly documentService: DocumentService;

  constructor(
    private readonly db: LobeChatDatabase,
    private readonly writer: PageWriter,
  ) {
    this.documentService = new DocumentService(db, writer.userId, writer.workspaceId);
  }

  async openSession(documentId: string): Promise<PageSession> {
    const room = createPageRoomClient();
    if (!room) throw new PageCollabUnavailableError();

    const { crdt, state: read } = await this.roomToOpen(documentId, room);
    let state = read ?? (await room.getState(documentId, crdt.kind));
    if (!state.bootstrapped) {
      await this.bootstrap(documentId, room, crdt);
      state = await room.getState(documentId, crdt.kind);
    }
    return this.sessionOf(documentId, room, state, crdt);
  }

  /**
   * Opens a session only on a room someone already uses. A room that was never
   * bootstrapped seeds itself from the stored page later, so a write to the
   * stored page loses nothing and needs no room.
   */
  async openLiveSession(
    documentId: string,
    { writesBody }: OpenLiveSessionOptions = {},
  ): Promise<RoomPageSession | undefined> {
    const room = createPageRoomClient();
    if (!room) return;

    const crdt = await this.crdtOf(documentId);
    const state = await room.getState(documentId, crdt.kind);
    if (!state.bootstrapped) return;
    if (crdt.roomCapBytes !== undefined && state.update.byteLength > crdt.roomCapBytes) {
      return this.leaveOverCapRoom(documentId, room, state, crdt);
    }
    if (writesBody && state.update.byteLength >= crdt.bodyWriteMaxBytes) {
      console.warn(
        '[page-collab] room %s holds %d bytes; refused a body write before loading it',
        documentId,
        state.update.byteLength,
      );
      throw new PageRoomTooLargeError();
    }
    return this.sessionOf(documentId, room, state, crdt);
  }

  /**
   * A room past the cap refuses everyone, so its page is edited alone on its
   * stored body, and a write to the row is the only one that can land. It is
   * never loaded here: building a fork of it holds the whole room on the request
   * thread, only for the room to refuse the result. A room the stored page shows
   * in full is dropped, so the next one seeds from the row; one holding edits the
   * page does not show yet (or nobody knows) projects them first: refused.
   */
  private async leaveOverCapRoom(
    documentId: string,
    room: PageRoomClient,
    state: PageRoomState,
    crdt: PageRoomCrdt,
  ): Promise<undefined> {
    const written = await redisService.pageCollab.lastPersistedRoomState(documentId);
    const stored =
      !!written && (await crdt.sameVersion(written, await crdt.versionOf(state.update)));
    if (stored) {
      // A plain drop: `too_large` is for blocked rooms. Nobody is subscribed to
      // a room past the cap, and one reopened later starts again from the row.
      const { pending } = await room.dropRoom(documentId, crdt.kind);
      if (!pending) {
        log(
          'dropped the saved room %s past the cap (%d bytes)',
          documentId,
          state.update.byteLength,
        );
        return;
      }
    }
    console.warn(
      '[page-collab] room %s holds %d bytes, past the room cap, with edits not stored yet; refused a write',
      documentId,
      state.update.byteLength,
    );
    throw new PageRoomTooLargeError();
  }

  private async sessionOf(
    documentId: string,
    room: PageRoomClient,
    state: PageRoomState,
    crdt: PageRoomCrdt,
  ): Promise<RoomPageSession> {
    const actor = `${this.writer.saveSource === 'llm_call' ? 'agent' : 'external'}:${this.writer.userId}`;
    // A Loro commit carries its writer, so peers can tell an agent's edit from a person's.
    const fork = await crdt.openFork(state.update, undefined, { commitMessage: actor });
    const title = fork.readTitle() ?? (await this.getStoredTitle(documentId));
    // Size when the session opened, so a commit that does not grow the page passes.
    const initialBytes =
      this.writer.writeSource === 'system'
        ? 0
        : documentBodyBytes({ editorData: fork.editor.export().editorData });

    return {
      commit: async () => {
        if (!fork.hasChanges()) return false;
        // Refuse before anything reaches the room, so a refused write leaves no partial state.
        await assertDocumentWriteWithinSizeLimit({
          bodyBytes: documentBodyBytes({ editorData: fork.editor.export().editorData }),
          previousBytes: initialBytes,
          source: this.writer.writeSource,
          userId: this.writer.userId,
          workspaceId: this.writer.workspaceId,
        });
        await room.pushUpdate(documentId, fork.diff(), {
          actor,
          baseServerWriteSeq: state.serverWriteSeq,
          crdt: crdt.kind,
        });
        try {
          await this.persist(documentId, fork, crdt);
        } catch (error) {
          // The room already holds the edit, and its next projection persists it.
          log('persist after commit failed for %s: %O', documentId, error);
        }
        return true;
      },
      draft: fork,
      // A version the user asked for: a body refused for its size must tell
      // them it was not saved, instead of reporting a saved version.
      persistAs: async (saveSource) => {
        try {
          await this.persist(documentId, fork, crdt, saveSource);
        } catch (error) {
          if (getDocumentSizeLimitErrorData(error)) throw error;
          log('persist as %s failed for %s: %O', saveSource, documentId, error);
        }
      },
      projectAsRead: async () => {
        await persistPageState(this.db, documentId, state.update, {
          crdt: crdt.kind,
          saveSource: 'autosave',
        });
      },
      readAtVersion: (recorded) => crdt.sameVersion(recorded, fork.baseVersion),
      serverWriteSeq: state.serverWriteSeq,
      setTitle: (next) => fork.setTitle(next),
      stateBytes: state.update.byteLength,
      // Only a conditional write reads it.
      get stateVector() {
        return fork.baseVersion;
      },
      title,
    };
  }

  // The room projects on its own schedule, always as autosave. Persisting here
  // records this edit as its own version, attributed to its writer, and lets the
  // caller read its write back right away.
  private async persist(
    documentId: string,
    fork: RoomFork,
    crdt: PageRoomCrdt,
    saveSource: DocumentHistorySaveSource = this.writer.saveSource,
  ) {
    await persistPageState(this.db, documentId, fork.encodeState(), {
      crdt: crdt.kind,
      history: historyAttributionOf(this.writer),
      saveSource,
      writeSource: this.writer.writeSource,
    });
  }

  private async getStoredTitle(documentId: string) {
    const row = await this.documentService.getDocumentById(documentId);
    if (!row) throw new Error(`Page document not found: ${documentId}`);
    return row.title ?? 'Untitled';
  }

  // The room the page collaborates in follows its stored format (`metadata.collabCrdt`).
  private async crdtOf(documentId: string) {
    const row = await this.documentService.getDocumentById(documentId);
    return roomCrdtOf(pageCrdtOf(row));
  }

  /**
   * The room a session may bootstrap. Rooms are created on Loro: a workspace page
   * not on Loro yet keeps using the Yjs room an older client still holds open, and
   * otherwise moves to Loro first. A personal page only has the Yjs room of a
   * client released before workspace-only rooms.
   */
  private async roomToOpen(
    documentId: string,
    room: PageRoomClient,
  ): Promise<{ crdt: PageRoomCrdt; state?: PageRoomState }> {
    const row = await this.documentService.getDocumentById(documentId);
    if (pageCrdtOf(row) === 'loro') return { crdt: roomCrdtOf('loro') };
    if (!row?.workspaceId) return { crdt: roomCrdtOf('yjs') };

    const state = await room.getState(documentId, 'yjs');
    if (state.bootstrapped) return { crdt: roomCrdtOf('yjs'), state };
    await movePageToLoro(this.db, documentId);
    return { crdt: roomCrdtOf('loro') };
  }

  private async bootstrap(documentId: string, room: PageRoomClient, crdt: PageRoomCrdt) {
    const row = await this.documentService.getDocumentById(documentId);
    if (!row) throw new Error(`Page document not found: ${documentId}`);

    const seed = await crdt.openFork(undefined, editorDataFromRow(row) ?? emptyEditorData());
    if (row.title) seed.setTitle(row.title);
    try {
      await room.pushUpdate(documentId, seed.diff(), {
        actor: 'bootstrap',
        bootstrap: true,
        crdt: crdt.kind,
      });
    } catch (error) {
      if (!(error instanceof PageRoomConflictError)) throw error;
      log('room %s bootstrapped concurrently', documentId);
    } finally {
      seed.destroy();
    }
  }
}
