import { documents } from '@lobechat/database/schemas';
import type { DocumentAccessScope } from '@lobechat/types';
import { and, inArray, isNotNull } from 'drizzle-orm';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import type { LobeChatDatabase } from '@/database/type';
import type { DocumentBodyCopyOptions } from '@/database/utils/documentBody';

import { copyStoredBody, readDocumentBody } from '../document/bodyStorage';

interface BodyBearing {
  documentId: string;
  editorData: Record<string, any> | null;
}

/**
 * {@link AgentDocumentModel} whose single-document reads carry the editor body
 * even when it is stored in S3, and whose copies re-store such a body under the
 * copy. Agent edits hydrate the editor from these reads; without the body they
 * would rebuild it from Markdown and save that over the formatted page.
 *
 * List reads are left as they are: callers only project their `content`.
 */
export class AgentDocModel extends AgentDocumentModel {
  private readonly bodyDb: LobeChatDatabase;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    documentAccessScope?: DocumentAccessScope,
  ) {
    super(db, userId, workspaceId, documentAccessScope);
    this.bodyDb = db;
  }

  private async withBodies<T extends BodyBearing>(docs: T[]): Promise<T[]> {
    const missing = docs.filter((doc) => doc.editorData == null).map((doc) => doc.documentId);
    if (missing.length === 0) return docs;

    const stored = await this.bodyDb
      .select({ bodyKey: documents.bodyKey, id: documents.id })
      .from(documents)
      .where(and(inArray(documents.id, missing), isNotNull(documents.bodyKey)));
    if (stored.length === 0) return docs;

    const keys = new Map(stored.map((row) => [row.id, row.bodyKey!]));
    return Promise.all(
      docs.map(async (doc) => {
        const key = doc.editorData == null ? keys.get(doc.documentId) : undefined;
        return key ? { ...doc, editorData: await readDocumentBody(key) } : doc;
      }),
    );
  }

  private async withBody<T extends BodyBearing>(doc: T | undefined): Promise<T | undefined> {
    return doc ? (await this.withBodies([doc]))[0] : doc;
  }

  override async findById(...args: Parameters<AgentDocumentModel['findById']>) {
    return this.withBody(await super.findById(...args));
  }

  override async findByIdWithOptions(
    ...args: Parameters<AgentDocumentModel['findByIdWithOptions']>
  ) {
    return this.withBody(await super.findByIdWithOptions(...args));
  }

  override async findByFilename(...args: Parameters<AgentDocumentModel['findByFilename']>) {
    return this.withBody(await super.findByFilename(...args));
  }

  override async findByParentAndFilename(
    ...args: Parameters<AgentDocumentModel['findByParentAndFilename']>
  ) {
    return this.withBody(await super.findByParentAndFilename(...args));
  }

  override async listByParentAndFilename(
    ...args: Parameters<AgentDocumentModel['listByParentAndFilename']>
  ) {
    return this.withBodies(await super.listByParentAndFilename(...args));
  }

  override async findByDocumentId(...args: Parameters<AgentDocumentModel['findByDocumentId']>) {
    return this.withBody(await super.findByDocumentId(...args));
  }

  override async copy(
    documentId: string,
    newTitle?: string,
    options: DocumentBodyCopyOptions = { copyStoredBody },
  ) {
    return super.copy(documentId, newTitle, options);
  }
}
