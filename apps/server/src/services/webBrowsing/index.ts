import { CRAWL_SAVE_MAX_CHARS } from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import type { LobeChatDatabase } from '@lobechat/database';
import { type DocumentAccessScope, ordinaryDocumentAccessScope } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { Md5 } from 'ts-md5';

import { DocumentModel } from '@/database/models/document';
import { TopicDocumentModel } from '@/database/models/topicDocument';
import { createAgentMarkdownSnapshot } from '@/server/services/agentDocuments/headlessEditor';
import { DocumentService } from '@/server/services/document';
import { isHeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker';
import { updateDocumentThroughRoom } from '@/server/services/pageCollab/bodyWriter';

export interface UpsertCrawledDocumentParams {
  /** The agent whose crawl this is; recorded when the page is new. */
  agentId?: string;
  content: string;
  /**
   * Crawler content type from `CrawlSuccessResult`. A `json` body is wrapped
   * in a fenced code block before persisting: the agent markdown snapshot
   * guard rejects raw JSON (markdown parsing would rewrite escapes and
   * emphasis), while fenced code blocks are stored byte-exact.
   */
  contentType?: 'json';
  description?: string;
  title: string;
  /** Link this topic to the page even when the URL and content are unchanged. */
  topicId?: string;
  url: string;
}

export interface UpsertCrawledDocumentResult {
  id: string;
  /**
   * - `created`: this URL is new in the caller's scope; a `documents` row was inserted.
   * - `updated`: the URL existed and the content changed; the row was updated
   *   and a `document_histories` snapshot was written.
   * - `unchanged`: the URL existed with byte-identical content; no write
   *   happened — repeat crawls of the same unchanged page short-circuit.
   */
  status: 'created' | 'updated' | 'unchanged';
}

const hashContent = (content: string): string => Md5.hashStr(content);

/**
 * Wrap a raw JSON crawl body in a fenced code block so it survives the agent
 * markdown snapshot guard: raw JSON is rejected (markdown parsing would drop
 * backslash escapes and pair `__`/`*` into emphasis), while fenced code
 * blocks are stored byte-exact and keep the JSON parseable.
 */
const wrapJsonCrawlContent = (content: string): string => `\`\`\`json\n${content.trim()}\n\`\`\``;

/**
 * The editor snapshot of a crawled page, or `undefined` when the headless editor could not produce
 * one (the conversion ran past its deadline, its thread ran out of memory, or the editor is busy).
 * Every other failure, such as the agent snapshot guard refusing the content, still throws.
 */
/**
 * A body that opens with markup: raw HTML or XML the crawler passed through. Markdown parsing can
 * drop all of it, which is what the agent snapshot's empty-result guard catches.
 */
const MARKUP_BODY_PATTERN = /^\s*</;

const editorUnavailableError = () =>
  new TRPCError({
    code: 'SERVICE_UNAVAILABLE',
    message:
      'The crawled page could not be converted for saving in time; nothing was saved for it this time.',
  });

const snapshotCrawledContent = async (content: string) => {
  try {
    return await createAgentMarkdownSnapshot(content);
  } catch (error) {
    if (!isHeadlessEditorUnavailableError(error)) throw error;
    console.warn(
      JSON.stringify({
        chars: content.length,
        event: 'web_browsing.crawl_snapshot_unavailable',
        reason: error.reason,
      }),
    );
    return undefined;
  }
};

/**
 * Single owner of "crawl a web page, persist it as a document" semantics.
 *
 * Both the server agent runtime (`serverRuntimes/webBrowsing.ts`) and the
 * client builtin-tool executor (`store/.../lobe-web-browsing.ts`) route
 * through `upsertCrawledDocument`, so dedupe + content-hash short-circuit +
 * `document_histories` snapshot all live in one place. Splitting these
 * across two call sites previously caused (client path created a
 * fresh row every crawl while the server path was being patched to dedupe).
 */
export class WebBrowsingDocumentService {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly workspaceId?: string;
  private readonly documentAccessScope: DocumentAccessScope;
  private readonly documentModel: DocumentModel;
  private readonly topicDocumentModel: TopicDocumentModel;
  private documentServiceInstance?: DocumentService;
  /**
   * Visibility of the agent that triggered this crawl. When set, newly-created
   * documents inherit it so private-agent output lands in the caller's private
   * Pages bucket rather than the workspace bucket.
   */
  private readonly callerAgentVisibility?: 'private' | 'public' | null;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    callerAgentVisibility?: 'private' | 'public' | null,
    documentAccessScope: DocumentAccessScope = ordinaryDocumentAccessScope,
  ) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.callerAgentVisibility = callerAgentVisibility;
    this.documentAccessScope = documentAccessScope;
    this.documentModel = new DocumentModel(
      db,
      userId,
      workspaceId,
      callerAgentVisibility,
      documentAccessScope,
    );
    this.topicDocumentModel = new TopicDocumentModel(db, userId, workspaceId, documentAccessScope);
  }

  private get documentService() {
    this.documentServiceInstance ??= new DocumentService(
      this.db,
      this.userId,
      this.workspaceId,
      this.callerAgentVisibility,
      this.documentAccessScope,
    );
    return this.documentServiceInstance;
  }

  upsertCrawledDocument = async (
    params: UpsertCrawledDocumentParams,
  ): Promise<UpsertCrawledDocumentResult> => {
    const { agentId, content, contentType, description, title, url } = params;
    // The junction insert does not enforce provenance: pin visitor writes to the authorized topic.
    const topicId =
      this.documentAccessScope.type === 'agentShare'
        ? this.documentAccessScope.topicId
        : params.topicId;

    // A page past the save limit costs the editor snapshot below tens of seconds
    // (on its worker thread) and builds megabytes of editor data. The crawl
    // runtime already skips such pages; this also covers older clients that
    // still send them.
    if (content.length > CRAWL_SAVE_MAX_CHARS) {
      throw new TRPCError({
        code: 'PAYLOAD_TOO_LARGE',
        message: `Crawled page is too long to save: ${content.length} characters, over the ${CRAWL_SAVE_MAX_CHARS}-character limit.`,
      });
    }

    // PostgreSQL text and jsonb columns reject NUL (`\u0000`), and one stray NUL
    // in a crawled page would fail the whole insert. Raw JSON bodies must be
    // fenced before hitting the markdown snapshot guard (see
    // `UpsertCrawledDocumentParams.contentType`).
    const safeContent = content.replaceAll('\u0000', '');
    const persistedContent =
      contentType === 'json' ? wrapJsonCrawlContent(safeContent) : safeContent;

    const existing = await this.documentModel.findBySource(url, 'web');

    let documentId: string;
    let status: UpsertCrawledDocumentResult['status'];

    if (existing) {
      if (hashContent(existing.content ?? '') === hashContent(persistedContent)) {
        // Byte-identical content → skip the write entirely. Both `documents`
        // and `document_histories` would only churn `updated_at`, which is
        // not worth the cost (and pollutes the history list with no-op rows).
        documentId = existing.id;
        status = 'unchanged';
      } else {
        const snapshot = await snapshotCrawledContent(persistedContent);
        // A row update cannot drop the stored editor data, and readers prefer it
        // over `content`: refreshing the Markdown alone would leave the page
        // showing the old crawl. Keep the previous version and say so.
        if (!snapshot) throw editorUnavailableError();
        // `DocumentService.updateDocument` runs inside a transaction and
        // writes a `document_histories` row when `editorData` differs from
        // the row's current snapshot, so each refresh becomes a revision.
        await updateDocumentThroughRoom(
          this.db,
          this.documentService,
          existing.id,
          {
            content: snapshot.content,
            editorData: snapshot.editorData,
            saveSource: 'llm_call',
            title,
            writeSource: 'system',
          },
          { userId: this.userId, workspaceId: this.workspaceId },
        );
        documentId = existing.id;
        status = 'updated';
      }
    } else {
      // Without an editor snapshot the page is saved as Markdown alone: every
      // reader (the page editor, `readDocument`) loads `content` when a row has
      // no editor data, and the first LiteXML read stores the snapshot it builds.
      // The empty-result guard needs the editor, so a body it exists for (one
      // that opens with markup) is not saved without it.
      const editorSnapshot = await snapshotCrawledContent(persistedContent);
      if (!editorSnapshot && MARKUP_BODY_PATTERN.test(persistedContent)) {
        throw editorUnavailableError();
      }
      const snapshot: { content: string; editorData?: Record<string, any> } = editorSnapshot ?? {
        content: persistedContent,
      };
      const created = await this.documentModel.create({
        content: snapshot.content,
        createdByAgentId: agentId,
        description,
        editorData: snapshot.editorData,
        fileType: 'article',
        filename: title,
        source: url,
        sourceType: 'web',
        title,
        totalCharCount: snapshot.content.length,
        totalLineCount: snapshot.content.split('\n').length,
        // Inherit the caller agent's visibility so a private agent's crawl
        // lands under the caller's private Pages. Public / null → fall
        // through to the model-layer default for `sourceType='web'`.
        ...(this.callerAgentVisibility === 'private' ? { visibility: 'private' as const } : {}),
      });
      documentId = created.id;
      status = 'created';
    }

    // Topic binding fires across all three statuses: the user may open the
    // same URL in a new topic on a later crawl, and the binding should
    // appear there even if the underlying document didn't change.
    // `topicDocumentModel.associate` is idempotent on (documentId, topicId).
    if (topicId) {
      await this.topicDocumentModel.associate({ documentId, topicId });
    }

    return { id: documentId, status };
  };
}
