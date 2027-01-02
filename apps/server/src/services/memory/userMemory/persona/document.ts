import { USER_MEMORY_PERSONA_FILE_TYPE } from '@lobechat/const';
import type { DocumentItem } from '@lobechat/database/schemas';
import { documentHistories, documents, userPersonaDocuments } from '@lobechat/database/schemas';
import type { UserPersonaDocument } from '@lobechat/types';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import isEqual from 'fast-deep-equal';

import {
  getUserPersonaForUpdateInTransaction,
  lockUserPersonaOwner,
  upsertUserPersonaInTransaction,
  type UpsertUserPersonaParams,
  UserPersonaModel,
  UserPersonaVersionNotFoundError,
  UserPersonaVersionSnapshotMissingError,
} from '@/database/models/userMemory/persona';
import type { LobeChatDatabase } from '@/database/type';
import { isValidEditorData } from '@/libs/editor/isValidEditorData';
import {
  createMarkdownEditorSnapshot,
  exportEditorDataSnapshot,
} from '@/server/services/agentDocuments/headlessEditor';
import { DocumentHistoryService } from '@/server/services/document/history';
import type { DocumentHistorySaveSource } from '@/server/services/document/types';
import { isHeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker';

const PERSONA_DOCUMENT_SOURCE_PREFIX = 'user-memory:persona:';
const DEFAULT_PERSONA_TITLE = 'Persona';

export const USER_AUTHORED_PERSONA_SAVE_SOURCES = new Set<DocumentHistorySaveSource>([
  'autosave',
  'manual',
  'restore',
]);

export interface PersonaVersionItem {
  createdAt: Date;
  id: string;
  nextVersion: number | null;
  previousVersion: number | null;
  saveSource?: DocumentHistorySaveSource;
  snapshotPersona: string | null;
  snapshotTagline: string | null;
}

export interface SavePersonaDocumentParams extends Omit<
  UpsertUserPersonaParams,
  'documentId' | 'recordLegacyHistory'
> {
  operationId?: string;
  saveSource?: DocumentHistorySaveSource;
}

export interface SavePersonaDocumentResult {
  backingDocumentId: string;
  document: UserPersonaDocument;
  historyId?: string;
}

const buildFallbackEditorData = (content: string): Record<string, any> => ({
  root: {
    children: content.split('\n').map((line) => ({
      children: line
        ? [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text: line,
              type: 'text',
              version: 1,
            },
          ]
        : [],
      direction: null,
      format: '',
      indent: 0,
      type: 'paragraph',
      version: 1,
    })),
    direction: null,
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
});

/**
 * Extracts readable plain text from Lexical `editorData` without spinning up a
 * headless editor — used for fast history list previews and editor-only syncs.
 */
export const extractPlainTextFromEditorData = (editorData: unknown): string => {
  if (!isValidEditorData(editorData)) return '';

  const blocks: string[] = [];

  const collectInline = (node: Record<string, unknown>): string => {
    if (typeof node.text === 'string') return node.text;
    if (typeof node.code === 'string') return node.code;
    if (!Array.isArray(node.children)) return '';
    return node.children
      .map((child) =>
        typeof child === 'object' && child !== null
          ? collectInline(child as Record<string, unknown>)
          : '',
      )
      .join('');
  };

  const root = editorData.root as Record<string, unknown>;
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      if (typeof child !== 'object' || child === null) continue;
      const text = collectInline(child as Record<string, unknown>);
      blocks.push(text);
    }
  }

  return blocks.join('\n').trim();
};

export const buildPersonaEditorData = async (content: string): Promise<Record<string, any>> => {
  if (!content.trim()) return buildFallbackEditorData('');

  try {
    const snapshot = await createMarkdownEditorSnapshot(content);
    if (isValidEditorData(snapshot.editorData)) return snapshot.editorData;
  } catch (error) {
    if (!isHeadlessEditorUnavailableError(error)) {
      console.warn(
        '[memory-user-memory:persona] failed to build Lexical editorData, using fallback',
        error,
      );
    }
  }

  return buildFallbackEditorData(content);
};

const exportPersonaMarkdownFromEditorData = async (
  editorData: Record<string, any>,
): Promise<string> => {
  const fallback = extractPlainTextFromEditorData(editorData);
  try {
    const snapshot = await exportEditorDataSnapshot({
      editorData,
      fallbackContent: fallback,
    });
    return snapshot.content.trim();
  } catch (error) {
    if (!isHeadlessEditorUnavailableError(error)) {
      console.warn(
        '[memory-user-memory:persona] failed to export Markdown from editorData, using plain text fallback',
        error,
      );
    }
    return fallback;
  }
};

const resolvePersonaTitle = (tagline?: string | null) => tagline?.trim() || DEFAULT_PERSONA_TITLE;

const buildBackingDocumentMetadata = (
  profile: string,
  tagline?: string | null,
  personaId?: string,
) => ({
  ...(personaId ? { personaId } : {}),
  personaProfile: profile,
  tagline: tagline ?? null,
});

/**
 * Coordinates `user_memory_persona_documents` with the canonical `documents` and
 * `document_histories` tables so user personas reuse the platform's document editing,
 * diffing, attribution, and version-restore infrastructure.
 */
export class PersonaDocumentService {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly personaModel: UserPersonaModel;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
    this.personaModel = new UserPersonaModel(db, userId);
  }

  private findBackingDocument = async (
    db: LobeChatDatabase,
    documentId: string,
  ): Promise<DocumentItem | undefined> => {
    const [doc] = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.userId, this.userId),
          isNull(documents.workspaceId),
        ),
      )
      .limit(1);

    return doc;
  };

  /**
   * Ensures an existing persona row has an attached, up-to-date backing row in
   * `documents`. Legacy rows without `document_id` are lazily backfilled on first
   * read or write without bumping the persona version.
   */
  ensureBackingDocument = async (
    profile = 'default',
  ): Promise<{ backingDocument: DocumentItem; persona: UserPersonaDocument } | null> => {
    const latest = await this.personaModel.getLatestPersonaDocument(profile);
    if (!latest) return null;

    const currentText = latest.persona ?? '';

    if (latest.documentId) {
      const existingDoc = await this.findBackingDocument(this.db, latest.documentId);
      if (
        existingDoc &&
        existingDoc.content === currentText &&
        isValidEditorData(existingDoc.editorData)
      ) {
        return { backingDocument: existingDoc, persona: latest };
      }
    }

    const nextEditorData = await buildPersonaEditorData(currentText);

    return this.db.transaction(async (tx) => {
      const txDb = tx as unknown as LobeChatDatabase;
      await lockUserPersonaOwner(tx, this.userId);
      const locked = await getUserPersonaForUpdateInTransaction(tx, this.userId, profile);
      if (!locked) return null;

      const lockedText = locked.persona ?? '';
      const lockedTitle = resolvePersonaTitle(locked.tagline);
      const editorData =
        lockedText === currentText ? nextEditorData : buildFallbackEditorData(lockedText);

      if (locked.documentId) {
        const existingDoc = await this.findBackingDocument(txDb, locked.documentId);
        if (existingDoc) {
          const contentChanged = existingDoc.content !== lockedText;
          if (!contentChanged && isValidEditorData(existingDoc.editorData)) {
            return { backingDocument: existingDoc, persona: locked };
          }

          const now = new Date();
          if (contentChanged && isValidEditorData(existingDoc.editorData)) {
            await new DocumentHistoryService(txDb, this.userId).createHistory({
              documentId: existingDoc.id,
              editorData: existingDoc.editorData,
              saveSource: 'system',
              savedAt: now,
            });
          }

          const [updatedDoc] = await tx
            .update(documents)
            .set({
              content: lockedText,
              description: locked.tagline ?? null,
              editorData,
              filename: lockedTitle,
              metadata: buildBackingDocumentMetadata(profile, locked.tagline, locked.id),
              title: lockedTitle,
              totalCharCount: lockedText.length,
              totalLineCount: lockedText.split('\n').length,
              updatedAt: now,
            })
            .where(eq(documents.id, existingDoc.id))
            .returning();

          return { backingDocument: updatedDoc!, persona: locked };
        }
      }

      const [createdDoc] = await tx
        .insert(documents)
        .values({
          content: lockedText,
          description: locked.tagline ?? null,
          editorData,
          fileType: USER_MEMORY_PERSONA_FILE_TYPE,
          filename: lockedTitle,
          metadata: buildBackingDocumentMetadata(profile, locked.tagline, locked.id),
          source: `${PERSONA_DOCUMENT_SOURCE_PREFIX}${profile}`,
          sourceType: 'agent',
          title: lockedTitle,
          totalCharCount: lockedText.length,
          totalLineCount: lockedText.split('\n').length,
          userId: this.userId,
          visibility: 'private',
          workspaceId: null,
        })
        .returning();

      await tx
        .update(userPersonaDocuments)
        .set({ documentId: createdDoc!.id })
        .where(
          and(eq(userPersonaDocuments.id, locked.id), eq(userPersonaDocuments.userId, this.userId)),
        );

      return {
        backingDocument: createdDoc!,
        persona: { ...locked, documentId: createdDoc!.id },
      };
    });
  };

  /**
   * Persists a persona revision to the backing `documents` row, appends the pre-edit
   * snapshot into `document_histories` (including a legacy baseline snapshot on first
   * migration), and updates the `user_memory_persona_documents` projection.
   */
  savePersona = async (params: SavePersonaDocumentParams): Promise<SavePersonaDocumentResult> => {
    const profile = params.profile ?? 'default';
    const preflightExisting = await this.personaModel.getLatestPersonaDocument(profile);
    const preflightBackingDoc = preflightExisting?.documentId
      ? await this.findBackingDocument(this.db, preflightExisting.documentId)
      : undefined;

    const nextEditorData = await buildPersonaEditorData(params.persona);

    // Pre-build a Lexical baseline outside the transaction when upgrading a legacy persona
    // row (or a backing document missing valid editorData) so the pre-update revision is
    // preserved in `document_histories` and can be diffed or restored.
    let preflightBaselineEditorData: Record<string, any> | undefined;
    if (preflightExisting?.persona) {
      if (isValidEditorData(preflightBackingDoc?.editorData)) {
        preflightBaselineEditorData = preflightBackingDoc.editorData;
      } else {
        preflightBaselineEditorData = await buildPersonaEditorData(preflightExisting.persona);
      }
    }

    return this.db.transaction(async (tx) => {
      const txDb = tx as unknown as LobeChatDatabase;
      await lockUserPersonaOwner(tx, this.userId);
      const existing = await getUserPersonaForUpdateInTransaction(tx, this.userId, profile);

      const nextTagline = params.tagline === undefined ? existing?.tagline : params.tagline;
      const nextTitle = resolvePersonaTitle(nextTagline);
      const now = params.capturedAt ?? new Date();
      const saveSource: DocumentHistorySaveSource =
        params.saveSource ?? (params.editedBy === 'user' ? 'manual' : 'llm_call');

      let backingDoc = existing?.documentId
        ? await this.findBackingDocument(txDb, existing.documentId)
        : undefined;

      let historyId: string | undefined;

      if (backingDoc) {
        const prevContent = backingDoc.content ?? '';
        const prevEditorData = isValidEditorData(backingDoc.editorData)
          ? backingDoc.editorData
          : (preflightBaselineEditorData ?? buildFallbackEditorData(prevContent));
        const bodyChanged =
          prevContent !== params.persona || !isEqual(prevEditorData, nextEditorData);

        if (
          bodyChanged ||
          backingDoc.title !== nextTitle ||
          backingDoc.description !== (nextTagline ?? null)
        ) {
          await tx
            .update(documents)
            .set({
              content: params.persona,
              description: nextTagline ?? null,
              editorData: nextEditorData,
              filename: nextTitle,
              metadata: buildBackingDocumentMetadata(profile, nextTagline, existing?.id),
              title: nextTitle,
              totalCharCount: params.persona.length,
              totalLineCount: params.persona.split('\n').length,
              updatedAt: now,
            })
            .where(eq(documents.id, backingDoc.id));
        }

        if (bodyChanged) {
          const history = await new DocumentHistoryService(txDb, this.userId).createHistory({
            documentId: backingDoc.id,
            editorData: prevEditorData,
            operationId: params.operationId,
            saveSource,
            savedAt: now,
          });
          historyId = history.id;
        }
      } else {
        const [createdDoc] = await tx
          .insert(documents)
          .values({
            content: params.persona,
            description: nextTagline ?? null,
            editorData: nextEditorData,
            fileType: USER_MEMORY_PERSONA_FILE_TYPE,
            filename: nextTitle,
            metadata: buildBackingDocumentMetadata(profile, nextTagline, existing?.id),
            source: `${PERSONA_DOCUMENT_SOURCE_PREFIX}${profile}`,
            sourceType: 'agent',
            title: nextTitle,
            totalCharCount: params.persona.length,
            totalLineCount: params.persona.split('\n').length,
            userId: this.userId,
            visibility: 'private',
            workspaceId: null,
          })
          .returning();

        backingDoc = createdDoc!;

        // Legacy persona existed without a backing document: preserve its pre-update
        // content as a baseline snapshot in `document_histories` whenever content changes.
        if (existing?.persona && existing.persona !== params.persona) {
          const baselineEditorData =
            preflightExisting?.persona === existing.persona && preflightBaselineEditorData
              ? preflightBaselineEditorData
              : buildFallbackEditorData(existing.persona);
          const history = await new DocumentHistoryService(txDb, this.userId).createHistory({
            documentId: backingDoc.id,
            editorData: baselineEditorData,
            operationId: params.operationId,
            saveSource,
            savedAt: now,
          });
          historyId = history.id;
        }
      }

      const { document } = await upsertUserPersonaInTransaction(tx, this.userId, {
        ...params,
        capturedAt: now,
        documentId: backingDoc.id,
        recordLegacyHistory: false,
      });

      return {
        backingDocumentId: backingDoc.id,
        document,
        historyId,
      };
    });
  };

  /**
   * Lists persona version history from `document_histories`.
   */
  listVersions = async (limit = 50, profile = 'default'): Promise<PersonaVersionItem[]> => {
    return (await this.personaModel.listVersions(limit, profile)) as PersonaVersionItem[];
  };

  /**
   * Restores a persona revision from `document_histories`.
   */
  restoreVersion = async (historyId: string, profile = 'default') => {
    const latest = await this.personaModel.getLatestPersonaDocument(profile);
    if (!latest?.documentId) throw new UserPersonaVersionNotFoundError();

    const [docHistory] = await this.db
      .select({
        editorData: documentHistories.editorData,
        id: documentHistories.id,
      })
      .from(documentHistories)
      .where(
        and(
          eq(documentHistories.id, historyId),
          eq(documentHistories.documentId, latest.documentId),
          eq(documentHistories.userId, this.userId),
          isNull(documentHistories.workspaceId),
        ),
      )
      .limit(1);

    if (!docHistory) throw new UserPersonaVersionNotFoundError();
    if (!isValidEditorData(docHistory.editorData)) {
      throw new UserPersonaVersionSnapshotMissingError();
    }

    const restoredMarkdown = await exportPersonaMarkdownFromEditorData(docHistory.editorData);
    const saved = await this.savePersona({
      editedBy: 'user',
      persona: restoredMarkdown,
      profile,
      saveSource: 'restore',
      tagline: latest.tagline,
    });
    return { document: saved.document };
  };

  /**
   * Returns whether the latest recorded change on the persona's backing document was
   * user-authored (`manual`, `autosave`, or `restore`), plus the most recent change
   * timestamp.
   */
  getEditAttribution = async (
    persona: UserPersonaDocument,
  ): Promise<{ lastEditedAt: Date; lastEditedByUser: boolean }> => {
    let lastEditedAt = persona.updatedAt;
    let lastEditedByUser = false;

    if (!persona.documentId) {
      return { lastEditedAt, lastEditedByUser };
    }

    const [backingDoc, latestHistory] = await Promise.all([
      this.findBackingDocument(this.db, persona.documentId),
      this.db
        .select({
          saveSource: documentHistories.saveSource,
          savedAt: documentHistories.savedAt,
        })
        .from(documentHistories)
        .where(
          and(
            eq(documentHistories.documentId, persona.documentId),
            eq(documentHistories.userId, this.userId),
            isNull(documentHistories.workspaceId),
          ),
        )
        .orderBy(desc(documentHistories.savedAt), desc(documentHistories.id))
        .limit(1),
    ]);

    if (backingDoc?.updatedAt && backingDoc.updatedAt > lastEditedAt) {
      lastEditedAt = backingDoc.updatedAt;
    }

    const latestDocHistory = latestHistory[0];
    if (latestDocHistory) {
      lastEditedByUser = USER_AUTHORED_PERSONA_SAVE_SOURCES.has(
        latestDocHistory.saveSource as DocumentHistorySaveSource,
      );
    }

    return { lastEditedAt, lastEditedByUser };
  };
}

/**
 * Mirrors a manual or restore edit made through `DocumentService.updateDocument`
 * back onto `user_memory_persona_documents` within the same DB transaction so chat
 * injection, FTS search, and `userMemory.getPersona` stay strictly in sync.
 */
export const syncBackingDocumentUpdateToPersona = async (
  tx: LobeChatDatabase,
  params: {
    content?: string;
    documentId: string;
    editorData?: Record<string, any>;
    previousTitle?: string | null;
    title?: string;
    updatedAt: Date;
    userId: string;
  },
): Promise<void> => {
  const nextPersona =
    params.content !== undefined
      ? params.content
      : params.editorData !== undefined
        ? extractPlainTextFromEditorData(params.editorData)
        : undefined;

  const titleChanged = params.title !== undefined && params.title !== params.previousTitle;
  if (nextPersona === undefined && !titleChanged) return;

  await tx
    .update(userPersonaDocuments)
    .set({
      capturedAt: params.updatedAt,
      ...(nextPersona !== undefined ? { persona: nextPersona } : {}),
      ...(titleChanged ? { tagline: params.title } : {}),
      updatedAt: params.updatedAt,
      version: sql`${userPersonaDocuments.version} + 1`,
    })
    .where(
      and(
        eq(userPersonaDocuments.userId, params.userId),
        eq(userPersonaDocuments.documentId, params.documentId),
      ),
    );
};
