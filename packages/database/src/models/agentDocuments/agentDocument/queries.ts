import { ordinaryDocumentAccessScope } from '@lobechat/types';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import {
  AGENT_SKILL_TEMPLATE_ID,
  agentDocuments,
  DOCUMENT_FOLDER_TYPE,
  documents,
  knowledgeBaseFiles,
  knowledgeBases,
} from '../../../schemas';
import type { LobeChatDatabase, Transaction } from '../../../type';
import { documentMatchesAccessScope } from '../../../utils/documentVisibility';
import { isUserKnowledgeBase } from '../../../utils/knowledgeBaseType';
import { isUuid } from '../../../utils/uuid';
import { buildWorkspaceWhere } from '../../../utils/workspace';
import { deriveAgentDocumentFields } from '../deriveFields';
import { canReadDocument, parseLoadRules, resolveDocumentAudience } from '../policy';
import {
  AgentAccess,
  type AgentDocument,
  type AgentDocumentContextQueryOptions,
  type AgentDocumentContextRow,
  type AgentDocumentListItem,
  type AgentDocumentListSourceType,
  type AgentDocumentPolicy,
  type AgentDocumentWithRules,
  type DocumentLoadFormat,
  PolicyLoad,
} from '../types';
import {
  agentDocOwnership,
  type AgentDocumentContext,
  documentOwnership,
  excludesPrivate,
  isHiddenFromConversation,
  withPrivateDocuments,
} from './context';
import type { AgentDocumentQueryOptions } from './types';
import {
  buildDeletedAtFilters,
  listItemColumns,
  listSourceTypeFilter,
  toAgentDocument,
  toAgentDocumentListItem,
} from './utils';

export async function findById(
  ctx: AgentDocumentContext,
  documentId: string,
  options?: AgentDocumentQueryOptions,
): Promise<AgentDocument | undefined> {
  return findByIdWithOptions(ctx, documentId, options);
}

export async function findByIdWithOptions(
  ctx: AgentDocumentContext,
  documentId: string,
  options?: AgentDocumentQueryOptions,
): Promise<AgentDocument | undefined> {
  const [result] = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        eq(agentDocuments.id, documentId),
        agentDocOwnership(ctx),
        ...buildDeletedAtFilters(options),
      ),
    )
    .limit(1);

  if (!result) return undefined;

  return toAgentDocument(result.settings, result.doc);
}

export async function findByAgent(
  ctx: AgentDocumentContext,
  agentId: string,
): Promise<AgentDocumentWithRules[]> {
  const results = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isNull(agentDocuments.deletedAt),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => {
    const item = toAgentDocument(settings, doc);
    return {
      ...item,
      ...deriveAgentDocumentFields(item),
      loadRules: parseLoadRules(item),
    };
  });
}

export async function listByAgent(
  ctx: AgentDocumentContext,
  agentId: string,
  options?: { excludeWeb?: boolean; parentId?: string; sourceType?: AgentDocumentListSourceType },
): Promise<AgentDocumentListItem[]> {
  const sourceType = options?.sourceType;
  const parentId = options?.parentId;
  const excludeWeb = options?.excludeWeb;
  const results = await ctx.db
    .select(listItemColumns)
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isNull(agentDocuments.deletedAt),
        ...listSourceTypeFilter(sourceType),
        ...(excludeWeb ? [ne(documents.sourceType, 'web')] : []),
        ...(parentId ? [eq(documents.parentId, parentId)] : []),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map((row) => toAgentDocumentListItem(row));
}

export async function findSkillDocsByAgent(
  ctx: AgentDocumentContext,
  agentId: string,
): Promise<AgentDocumentWithRules[]> {
  const results = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isNull(agentDocuments.deletedAt),
        or(
          eq(agentDocuments.templateId, AGENT_SKILL_TEMPLATE_ID),
          like(documents.fileType, 'skills/%'),
        ),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => {
    const item = toAgentDocument(settings, doc);
    return {
      ...item,
      ...deriveAgentDocumentFields(item),
      loadRules: parseLoadRules(item),
    };
  });
}

export async function findContextByAgent(
  ctx: AgentDocumentContext,
  agentId: string,
  options?: AgentDocumentContextQueryOptions,
): Promise<AgentDocumentContextRow[]> {
  if (!options?.excludeProgressive) return selectContextRows(ctx, agentId);

  // The load policy is filtered on the binding, where an index covers it. Asking for
  // "always, or a folder" in one query has to join every document of the agent to learn
  // its type, only to drop nearly all of them.
  const rows = await selectContextRows(
    ctx,
    agentId,
    eq(agentDocuments.policyLoad, PolicyLoad.ALWAYS),
  );
  const known = new Set(rows.map((row) => row.documentId));
  const parentIds = [
    ...new Set(rows.flatMap(({ parentId }) => (parentId && !known.has(parentId) ? parentId : []))),
  ];
  if (parentIds.length === 0) return rows;

  const folders = await selectContextRows(
    ctx,
    agentId,
    and(
      inArray(agentDocuments.documentId, parentIds),
      eq(documents.fileType, DOCUMENT_FOLDER_TYPE),
    ),
  );
  return [...rows, ...folders];
}

async function selectContextRows(
  ctx: AgentDocumentContext,
  agentId: string,
  filter?: SQL,
): Promise<AgentDocumentContextRow[]> {
  const results = await ctx.db
    .select({
      doc: {
        content: sql<string>`
          CASE
            WHEN ${agentDocuments.policyLoad} = ${PolicyLoad.ALWAYS}
              THEN COALESCE(${documents.content}, '')
            ELSE ''
          END
        `.as('content'),
        // Context rendering never reads `description`, and across thousands of
        // progressive rows it is a large share of the bytes; keep it on `always` rows.
        description: sql<string | null>`
          CASE
            WHEN ${agentDocuments.policyLoad} = ${PolicyLoad.ALWAYS} THEN ${documents.description}
            ELSE NULL
          END
        `.as('description'),
        editorData: sql<Record<string, any> | null>`
          CASE
            WHEN ${agentDocuments.policyLoad} = ${PolicyLoad.ALWAYS} THEN ${documents.editorData}
            ELSE NULL
          END
        `.as('editor_data'),
        filename: documents.filename,
        fileType: documents.fileType,
        parentId: documents.parentId,
        sourceType: documents.sourceType,
        title: documents.title,
        totalCharCount: documents.totalCharCount,
      },
      settings: {
        agentId: agentDocuments.agentId,
        createdAt: agentDocuments.createdAt,
        documentId: agentDocuments.documentId,
        id: agentDocuments.id,
        policy: agentDocuments.policy,
        policyLoad: agentDocuments.policyLoad,
        policyLoadFormat: agentDocuments.policyLoadFormat,
        policyLoadPosition: agentDocuments.policyLoadPosition,
        policyLoadRule: agentDocuments.policyLoadRule,
        templateId: agentDocuments.templateId,
        updatedAt: agentDocuments.updatedAt,
      },
    })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isNull(agentDocuments.deletedAt),
        filter,
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => {
    const policy = (settings.policy as AgentDocumentPolicy | null) ?? null;
    const item: Omit<
      AgentDocumentContextRow,
      'category' | 'isFolder' | 'isSkillBundle' | 'isSkillIndex' | 'loadRules'
    > = {
      content: doc.content,
      contentCharCount: doc.totalCharCount,
      createdAt: settings.createdAt,
      description: doc.description ?? null,
      documentId: settings.documentId,
      editorData: doc.editorData ?? null,
      filename: doc.filename ?? '',
      fileType: doc.fileType,
      id: settings.id,
      parentId: doc.parentId ?? null,
      policy,
      policyLoad: settings.policyLoad as PolicyLoad,
      policyLoadFormat: settings.policyLoadFormat as DocumentLoadFormat,
      policyLoadPosition: settings.policyLoadPosition,
      policyLoadRule: settings.policyLoadRule,
      sourceType: doc.sourceType,
      templateId: settings.templateId ?? null,
      title: doc.title ?? doc.filename ?? '',
      updatedAt: settings.updatedAt,
    };
    return {
      ...item,
      ...deriveAgentDocumentFields(item),
      loadRules: parseLoadRules(item),
    };
  });
}

export async function findByDocumentIds(
  ctx: AgentDocumentContext,
  agentId: string,
  documentIds: string[],
): Promise<AgentDocumentWithRules[]> {
  if (documentIds.length === 0) return [];

  const results = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        inArray(agentDocuments.documentId, documentIds),
        isNull(agentDocuments.deletedAt),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => {
    const item = toAgentDocument(settings, doc);
    return {
      ...item,
      ...deriveAgentDocumentFields(item),
      loadRules: parseLoadRules(item),
    };
  });
}

/**
 * Every binding of `agentId` matching the given references, deleted ones included.
 *
 * Use when:
 * - Deciding whether a historical document read in a conversation still refers to a live
 *   binding, so a deleted or disabled document's old content can be withheld from the model.
 *
 * Expects:
 * - `refs` mixes `documents.id` values (`docs_*`) and `agent_documents.id` UUIDs; any other
 *   value is ignored, so a malformed id never reaches the UUID column.
 *
 * Returns:
 * - The matching rows' identity, soft-delete marker and owner access bitmask. A document this
 *   conversation may not use (`private` audience) comes back without read access, so it reads as
 *   withdrawn here instead of as one that was never bound.
 */
export async function listBindingStatesByRefs(
  ctx: AgentDocumentContext,
  agentId: string,
  refs: string[],
): Promise<{ accessSelf: number; deletedAt: Date | null; documentId: string; id: string }[]> {
  const bindingIds = [...new Set(refs.filter(isUuid))];
  const documentIds = [...new Set(refs.filter((ref) => !isUuid(ref) && ref.length > 0))];
  if (bindingIds.length === 0 && documentIds.length === 0) return [];

  const matchesRef = or(
    ...(documentIds.length > 0 ? [inArray(agentDocuments.documentId, documentIds)] : []),
    ...(bindingIds.length > 0 ? [inArray(agentDocuments.id, bindingIds)] : []),
  );

  const rows = await ctx.db
    .select({
      accessSelf: agentDocuments.accessSelf,
      deletedAt: agentDocuments.deletedAt,
      documentId: agentDocuments.documentId,
      id: agentDocuments.id,
      policy: agentDocuments.policy,
    })
    .from(agentDocuments)
    .where(
      and(
        agentDocOwnership(withPrivateDocuments(ctx)),
        eq(agentDocuments.agentId, agentId),
        matchesRef,
      ),
    );

  return rows.map(({ policy, ...row }) =>
    isHiddenFromConversation(ctx, policy as AgentDocumentPolicy | null)
      ? { ...row, accessSelf: 0 }
      : row,
  );
}

/** `refs` as rows of `ref(value)`: one JSON parameter, so the statement never grows with them. */
const refRows = (refs: string[]) =>
  sql`json_array_elements_text(${JSON.stringify(refs)}::json) AS ref(value)`;

const isReadableBinding = () => sql`(${agentDocuments.accessSelf} & ${AgentAccess.READ}) <> 0`;

/**
 * Which of `refs` this conversation has no readable binding of `agentId` for.
 *
 * Use when:
 * - Checking references that are expected to be fine on every model call.
 *   {@link listBindingStatesByRefs} returns a row per reference; this returns only the ones
 *   that lost access.
 *
 * Expects:
 * - `refs` mixes `documents.id` values and `agent_documents.id` UUIDs.
 *
 * Returns:
 * - The refs, as given, whose binding is gone, lost READ access, is outside the caller's
 *   scope, or is `private` in a conversation other people can see. A soft-deleted binding that
 *   is still readable is not one of them: deleting a document is not losing permission to it.
 */
export async function listUnreadableRefs(
  ctx: AgentDocumentContext,
  agentId: string,
  refs: string[],
): Promise<string[]> {
  const unreadable = async (ids: string[], matchesRef: SQL) => {
    if (ids.length === 0) return [];
    // A scalar subquery and not NOT EXISTS: the planner turns the latter into a hash anti join
    // that reads every document of the agent, however few refs are asked about.
    const readableBinding = ctx.db
      .select({ id: agentDocuments.id })
      .from(agentDocuments)
      .where(
        and(
          matchesRef,
          agentDocOwnership(ctx),
          eq(agentDocuments.agentId, agentId),
          isReadableBinding(),
        ),
      )
      .limit(1);
    const rows = await ctx.db
      .select({ ref: sql<string>`ref.value` })
      .from(refRows(ids))
      .where(isNull(sql`(${readableBinding})`));
    return rows.map((row) => row.ref);
  };

  const unique = [...new Set(refs)];
  const [bindingIds, documentIds] = await Promise.all([
    unreadable(
      unique.filter((ref) => isUuid(ref)),
      sql`${agentDocuments.id} = ref.value::uuid`,
    ),
    unreadable(
      unique.filter((ref) => !isUuid(ref)),
      sql`${agentDocuments.documentId} = ref.value`,
    ),
  ]);
  return [...bindingIds, ...documentIds];
}

/**
 * Which of `ids` are documents of `agentId`, and through which binding.
 *
 * Use when:
 * - Working out which of the ids a conversation mentions are the agent's own documents. An id
 *   may be a binding, a document, or an uploaded file behind a document.
 *
 * Returns:
 * - Each id that matches, with its binding ids (a file can back several). Removed, paused and unreadable bindings count,
 *   and so do `private` ones the conversation cannot see: whether the document may still be
 *   used is a separate question ({@link listUnreadableRefs}). Folders have no content and do not.
 */
export async function findBindingIdsByRefs(
  ctx: AgentDocumentContext,
  agentId: string,
  ids: string[],
): Promise<Record<string, string[]>> {
  const unique = [...new Set(ids)];
  // One lookup per id type, each through its own index; an OR over all three reads every
  // document of the agent instead.
  const lookup = async (values: string[], column: PgColumn, value = sql`ref.value`) =>
    values.length === 0
      ? []
      : ctx.db
          .select({ bindingId: agentDocuments.id, ref: column })
          .from(agentDocuments)
          .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
          .where(
            and(
              // One parameter for all ids: tool results can name more than a statement accepts.
              // As an array and not a joined set, which the planner matches by reading every
              // document of the agent.
              sql`${column} = ANY(ARRAY(SELECT ${value} FROM ${refRows(values)}))`,
              agentDocOwnership(withPrivateDocuments(ctx)),
              eq(agentDocuments.agentId, agentId),
              ne(documents.fileType, DOCUMENT_FOLDER_TYPE),
            ),
          );
  const rows = await Promise.all([
    lookup(
      unique.filter((id) => isUuid(id)),
      agentDocuments.id,
      sql`ref.value::uuid`,
    ),
    lookup(
      unique.filter((id) => id.startsWith('docs_')),
      agentDocuments.documentId,
    ),
    lookup(
      unique.filter((id) => id.startsWith('file_')),
      documents.fileId,
    ),
  ]);
  const held: Record<string, string[]> = {};
  for (const { bindingId, ref } of rows.flat()) (held[ref as string] ??= []).push(bindingId);
  return held;
}

/**
 * Which of these bindings an earlier prompt may have shown, given what it is known to have listed.
 *
 * Use when:
 * - Reducing a recorded list of every document an agent had to what its prompts could contain.
 *   A document that stayed progressive only ever appears as an index row, or in the result of a
 *   tool that names it.
 *
 * Expects:
 * - `agentIds` are the agents whose documents the list may hold.
 * - `listedDocumentIds` are `documents.id` and `documents.file_id` values the prompts or the
 *   tool results of the conversation name.
 * - `unchangedSince` is no later than the first of those prompts.
 *
 * Returns:
 * - Every id that is not provably unseen: `always` or disabled now, changed since
 *   `unchangedSince` other than by being created (the load policy may be what changed),
 *   backing a listed document, no longer readable, or gone.
 */
export async function listPossiblyInjectedBindingIds(
  ctx: AgentDocumentContext,
  bindingIds: string[],
  options: { agentIds: string[]; listedDocumentIds: string[]; unchangedSince: Date },
): Promise<string[]> {
  const ids = [...new Set(bindingIds)];
  if (ids.length === 0 || options.agentIds.length === 0) return ids;

  const listedFileIds = options.listedDocumentIds.filter((id) => id.startsWith('file_'));
  const unseen = ctx.db
    .select({ id: agentDocuments.id })
    .from(agentDocuments)
    .where(
      and(
        sql`${agentDocuments.id} = ref.value::uuid`,
        agentDocOwnership(ctx),
        inArray(agentDocuments.agentId, options.agentIds),
        eq(agentDocuments.policyLoad, PolicyLoad.PROGRESSIVE),
        or(
          lt(agentDocuments.updatedAt, options.unchangedSince),
          // Created during the conversation and never changed: progressive from the start.
          eq(agentDocuments.updatedAt, agentDocuments.createdAt),
        ),
        isReadableBinding(),
        options.listedDocumentIds.length > 0
          ? notInArray(agentDocuments.documentId, options.listedDocumentIds)
          : undefined,
        listedFileIds.length > 0
          ? notInArray(
              agentDocuments.documentId,
              ctx.db
                .select({ id: documents.id })
                .from(documents)
                .where(inArray(documents.fileId, listedFileIds)),
            )
          : undefined,
      ),
    );
  // The list holds most of the agent's documents, so reading them as one set is right here.
  const rows = await ctx.db
    .select({ ref: sql<string>`ref.value` })
    .from(refRows(ids))
    .where(notExists(unseen));
  return rows.map((row) => row.ref);
}

/**
 * Which of these documents or files `agentId` keeps `private`.
 *
 * Use when:
 * - A tool reaches documents by library or file id, past the agent's own document queries, in a
 *   conversation other people can see.
 *
 * Expects:
 * - `ids` mixes `documents.id` and `files.id` values.
 *
 * Returns:
 * - The matching subset of `ids`. One file can have several rows (its parsed text, an import into
 *   the agent), and the rule set on one covers them all. A document another agent keeps private
 *   counts too, unless `agentId` holds it itself with a wider audience.
 */
export async function listPrivateDocumentIds(
  ctx: AgentDocumentContext,
  ids: string[],
  agentId?: string,
): Promise<string[]> {
  const uniqueIds = [...new Set(ids)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) return [];

  const backed = await ctx.db
    .select({ fileId: documents.fileId, id: documents.id })
    .from(documents)
    .where(
      and(
        buildWorkspaceWhere({ userId: ctx.userId, workspaceId: ctx.workspaceId }, documents),
        inArray(documents.id, uniqueIds),
        isNotNull(documents.fileId),
      ),
    );
  const fileOf = new Map(backed.map(({ fileId, id }) => [id, fileId]));
  const fileIds = [...new Set([...uniqueIds, ...backed.flatMap(({ fileId }) => fileId ?? [])])];

  const bindings = await ctx.db
    .select({
      agentId: agentDocuments.agentId,
      documentId: agentDocuments.documentId,
      fileId: documents.fileId,
      policy: agentDocuments.policy,
    })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(withPrivateDocuments(ctx)),
        isNull(agentDocuments.deletedAt),
        or(inArray(agentDocuments.documentId, uniqueIds), inArray(documents.fileId, fileIds)),
      ),
    );

  const isPrivate = ({ policy }: (typeof bindings)[number]) =>
    resolveDocumentAudience(policy as AgentDocumentPolicy | null) === 'private';

  return uniqueIds.filter((id) => {
    // The agent's rule for this very row decides, whatever other rows of the file say.
    const exact = bindings.find((row) => row.agentId === agentId && row.documentId === id);
    if (exact) return isPrivate(exact);

    const fileId = fileOf.get(id) ?? id;
    const related = bindings.filter((row) => row.documentId === id || row.fileId === fileId);
    return (
      related.some(isPrivate) && !related.some((row) => row.agentId === agentId && !isPrivate(row))
    );
  });
}

/**
 * Whether deleting this library would take a `private` document of any agent with it, filed
 * there directly or through its file.
 */
export async function hasPrivateDocumentsInLibrary(
  ctx: AgentDocumentContext,
  knowledgeBaseId: string,
): Promise<boolean> {
  const libraryFiles = ctx.db
    .select({ fileId: knowledgeBaseFiles.fileId })
    .from(knowledgeBaseFiles)
    .where(eq(knowledgeBaseFiles.knowledgeBaseId, knowledgeBaseId));

  const rows = await ctx.db
    .select({ policy: agentDocuments.policy })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(withPrivateDocuments(ctx)),
        isNull(agentDocuments.deletedAt),
        or(eq(documents.knowledgeBaseId, knowledgeBaseId), inArray(documents.fileId, libraryFiles)),
      ),
    );

  return rows.some(
    ({ policy }) => resolveDocumentAudience(policy as AgentDocumentPolicy | null) === 'private',
  );
}

/**
 * Which of these documents or files this conversation may not use, by any tool. None in the
 * owner's own conversations. Takes and returns ids like {@link listPrivateDocumentIds}.
 */
export async function listHiddenDocumentIds(
  ctx: AgentDocumentContext,
  ids: string[],
  agentId?: string,
): Promise<string[]> {
  return excludesPrivate(ctx) ? listPrivateDocumentIds(ctx, ids, agentId) : [];
}

/**
 * Which of the given backing document ids still have a `documents` row, in any scope.
 *
 * Use when:
 * - Telling a permanently deleted document (row gone, nothing left to tombstone it) apart from
 *   one that exists but is out of the caller's scope, e.g. another owner's knowledge-base page.
 *
 * Returns:
 * - The existing subset of `documentIds`. Only existence is exposed, never content.
 */
export async function listExistingDocumentIds(
  ctx: AgentDocumentContext,
  documentIds: string[],
): Promise<string[]> {
  const ids = [...new Set(documentIds)].filter((id) => id.length > 0 && !isUuid(id));
  if (ids.length === 0) return [];

  const rows = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, ids));
  return rows.map((row) => row.id);
}

/**
 * Which backing documents are knowledge-base items: filed directly under a user library or
 * backed by a file added to one.
 *
 * An agent's or project's dedicated space does not count: it only stores what its owner
 * wrote, so a document there has no life apart from its bindings.
 *
 * Use when:
 * - Removing a document from an agent must not revoke the same document where it is still a
 *   live knowledge-base page.
 *
 * Returns:
 * - The subset of `documentIds` that belong to a knowledge base, in one query.
 */
export async function listKnowledgeBaseMemberIds(
  ctx: AgentDocumentContext,
  documentIds: string[],
): Promise<string[]> {
  const ids = [...new Set(documentIds)].filter((id) => id.length > 0 && !isUuid(id));
  if (ids.length === 0) return [];

  const rows = await ctx.db
    .selectDistinct({ id: documents.id })
    .from(documents)
    .leftJoin(knowledgeBaseFiles, eq(documents.fileId, knowledgeBaseFiles.fileId))
    // Either way in: filed directly, or through the file the document is backed by. A page
    // created in a library has both, so each has to be a user library to count.
    .innerJoin(
      knowledgeBases,
      or(
        eq(documents.knowledgeBaseId, knowledgeBases.id),
        eq(knowledgeBaseFiles.knowledgeBaseId, knowledgeBases.id),
      ),
    )
    .where(and(documentOwnership(ctx), inArray(documents.id, ids), isUserKnowledgeBase()));

  return rows.map((row) => row.id);
}

/**
 * Which backing documents were agent documents that no agent may read any more — every
 * binding is soft-deleted or lost read access (disabled) — and that are not knowledge-base
 * items either.
 *
 * Use when:
 * - A generic document read (e.g. the knowledge-base `readKnowledge` tool on `docs_*` ids)
 *   must not resurrect a document the user deleted or disabled on every agent, while
 *   documents that were never agent documents, or that are still knowledge-base pages, stay
 *   readable.
 *
 * Returns:
 * - The matching subset of `documentIds`, resolved with a constant number of queries.
 */
export async function listRevokedFromAllAgents(
  ctx: AgentDocumentContext,
  documentIds: string[],
): Promise<string[]> {
  const ids = [...new Set(documentIds)].filter((id) => id.length > 0 && !isUuid(id));
  if (ids.length === 0) return [];

  const bindings = await ctx.db
    .select({
      accessSelf: agentDocuments.accessSelf,
      deletedAt: agentDocuments.deletedAt,
      documentId: agentDocuments.documentId,
    })
    .from(agentDocuments)
    .where(
      and(agentDocOwnership(withPrivateDocuments(ctx)), inArray(agentDocuments.documentId, ids)),
    );

  const live = new Set(
    bindings.filter((row) => !row.deletedAt && canReadDocument(row)).map((row) => row.documentId),
  );
  const candidates = [
    ...new Set(bindings.map((row) => row.documentId).filter((id) => !live.has(id))),
  ];
  if (candidates.length === 0) return [];

  const knowledgeBaseMembers = new Set(await listKnowledgeBaseMemberIds(ctx, candidates));
  return candidates.filter((id) => !knowledgeBaseMembers.has(id));
}

export async function listByDocumentIds(
  ctx: AgentDocumentContext,
  agentId: string,
  documentIds: string[],
  options?: { sourceType?: AgentDocumentListSourceType },
): Promise<AgentDocumentListItem[]> {
  if (documentIds.length === 0) return [];

  const sourceType = options?.sourceType;
  const results = await ctx.db
    .select(listItemColumns)
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        inArray(agentDocuments.documentId, documentIds),
        isNull(agentDocuments.deletedAt),
        ...listSourceTypeFilter(sourceType),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map((row) => toAgentDocumentListItem(row));
}

export async function hasByAgent(ctx: AgentDocumentContext, agentId: string): Promise<boolean> {
  const [result] = await ctx.db
    .select({ id: agentDocuments.id })
    .from(agentDocuments)
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isNull(agentDocuments.deletedAt),
      ),
    )
    .limit(1);

  return !!result;
}

export async function findByTemplate(
  ctx: AgentDocumentContext,
  agentId: string,
  templateId: string,
): Promise<AgentDocumentWithRules[]> {
  const results = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        eq(agentDocuments.templateId, templateId),
        isNull(agentDocuments.deletedAt),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => {
    const item = toAgentDocument(settings, doc);
    return {
      ...item,
      ...deriveAgentDocumentFields(item),
      loadRules: parseLoadRules(item),
    };
  });
}

export async function findByFilename(
  ctx: AgentDocumentContext,
  agentId: string,
  filename: string,
  options?: AgentDocumentQueryOptions,
): Promise<AgentDocument | undefined> {
  const [result] = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        eq(documents.filename, filename),
        ...buildDeletedAtFilters(options),
      ),
    )
    .orderBy(asc(agentDocuments.createdAt), asc(agentDocuments.id))
    .limit(1);

  if (!result) return undefined;

  return toAgentDocument(result.settings, result.doc);
}

export async function findByDocumentId(
  ctx: AgentDocumentContext,
  agentId: string,
  documentId: string,
  options?: AgentDocumentQueryOptions,
): Promise<AgentDocument | undefined> {
  const [result] = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        eq(agentDocuments.documentId, documentId),
        ...buildDeletedAtFilters(options),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt))
    .limit(1);

  if (!result) return undefined;

  return toAgentDocument(result.settings, result.doc);
}

/**
 * Whether the agent may read the document a binding or document id names, `undefined` when it
 * holds none. This finds the row that {@link findByIdWithOptions} and {@link findByDocumentId}
 * find, without its content, which can be megabytes.
 */
export async function findReadAccess(
  ctx: AgentDocumentContext,
  agentId: string,
  ref: string,
): Promise<boolean | undefined> {
  const [binding] = await ctx.db
    .select({ accessSelf: agentDocuments.accessSelf })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        isUuid(ref) ? eq(agentDocuments.id, ref) : eq(agentDocuments.documentId, ref),
        ...buildDeletedAtFilters(),
      ),
    )
    .orderBy(desc(agentDocuments.updatedAt))
    .limit(1);

  return binding && canReadDocument(binding);
}

export async function listDeletedByAgent(
  ctx: AgentDocumentContext,
  agentId: string,
): Promise<AgentDocument[]> {
  const results = await ctx.db
    .select({ doc: documents, settings: agentDocuments })
    .from(agentDocuments)
    .innerJoin(documents, eq(agentDocuments.documentId, documents.id))
    .where(
      and(
        agentDocOwnership(ctx),
        eq(agentDocuments.agentId, agentId),
        documentOwnership(ctx),
        isNotNull(agentDocuments.deletedAt),
      ),
    )
    .orderBy(desc(agentDocuments.deletedAt), desc(agentDocuments.updatedAt));

  return results.map(({ settings, doc }) => toAgentDocument(settings, doc));
}

/**
 * Bindings of these agents, trashed ones included, with the documents they bind.
 *
 * Expects:
 * - `trx` is the caller-owned transaction about to delete them.
 */
export async function listBindingsByAgents(
  ctx: AgentDocumentContext,
  trx: Transaction,
  agentIds: string[],
): Promise<{ documentId: string; id: string }[]> {
  return trx
    .select({ documentId: agentDocuments.documentId, id: agentDocuments.id })
    .from(agentDocuments)
    .where(and(agentDocOwnership(ctx), inArray(agentDocuments.agentId, agentIds)));
}

/**
 * Trashed bindings, across every owner, whose deletion predates `deletedBefore`
 * — oldest first, so a bounded sweep drains the backlog in order. Visitor-owned
 * share documents are excluded: an owner-scoped purge cannot reach them.
 */
export async function listExpiredTrash(
  db: LobeChatDatabase,
  options: { deletedBefore: Date; limit: number },
): Promise<{ agentId: string; id: string; userId: string; workspaceId: string | null }[]> {
  return db
    .select({
      agentId: agentDocuments.agentId,
      id: agentDocuments.id,
      userId: agentDocuments.userId,
      workspaceId: agentDocuments.workspaceId,
    })
    .from(agentDocuments)
    .innerJoin(documents, eq(documents.id, agentDocuments.documentId))
    .where(
      and(
        lte(agentDocuments.deletedAt, options.deletedBefore),
        documentMatchesAccessScope(documents.metadata, ordinaryDocumentAccessScope),
      ),
    )
    .orderBy(asc(agentDocuments.deletedAt), asc(agentDocuments.id))
    .limit(options.limit);
}
