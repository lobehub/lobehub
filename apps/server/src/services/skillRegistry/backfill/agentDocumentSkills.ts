import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentDocuments,
  agents,
  DOCUMENT_FOLDER_TYPE,
  documents,
  SKILL_BUNDLE_FILE_TYPE,
  SKILL_INDEX_FILE_TYPE,
  SKILL_MANAGEMENT_SOURCE,
} from '@lobechat/database/schemas';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import { AgentSkillRegistryModel } from '@/database/models/agentSkillRegistry';

import { validateSkillName } from '../../skillManagement/frontmatter';
import { type SkillFileInput, SkillRegistryError, SkillRegistryService } from '../index';
import {
  type BackfillOptions,
  type BackfillStats,
  countSkip,
  emptyStats,
  errorMessage,
  isMigratedFrom,
  splitSkillMd,
  toSingleLine,
} from './shared';

/** Folders below a bundle followed when collecting its files. */
const MAX_FOLDER_DEPTH = 8;

const STORE = 'agent-documents';

type ChildRow = {
  content: string | null;
  fileId: string | null;
  fileType: string;
  filename: string | null;
  id: string;
  metadata: Record<string, any> | null;
  parentId: string | null;
};

const notTrashed = sql`${documents.isDeleted} IS NOT TRUE`;

/** Live children of these documents, every level down to `MAX_FOLDER_DEPTH`. */
const loadDescendants = async (db: LobeChatDatabase, rootIds: string[]) => {
  const all: ChildRow[] = [];
  let parents = rootIds;
  for (let depth = 0; parents.length && depth <= MAX_FOLDER_DEPTH; depth++) {
    const rows = await db
      .select({
        content: documents.content,
        fileId: documents.fileId,
        fileType: documents.fileType,
        filename: documents.filename,
        id: documents.id,
        metadata: documents.metadata,
        parentId: documents.parentId,
      })
      .from(documents)
      .where(and(inArray(documents.parentId, parents), notTrashed));
    all.push(...rows);
    parents = rows.filter((row) => row.fileType === DOCUMENT_FOLDER_TYPE).map((row) => row.id);
  }
  return all;
};

/**
 * A bundle's `SKILL.md` and the files beside it, by path. A binary document
 * (bytes in a `files` row, no text) is reported rather than packaged: the
 * agent-document runtime never served one either.
 */
const collectBundle = (bundleId: string, descendants: ChildRow[]) => {
  const byParent = new Map<string, ChildRow[]>();
  for (const row of descendants) {
    const list = byParent.get(row.parentId!) ?? [];
    list.push(row);
    byParent.set(row.parentId!, list);
  }
  const direct = byParent.get(bundleId) ?? [];
  const index = direct.find((row) => row.fileType === SKILL_INDEX_FILE_TYPE);
  const files: SkillFileInput[] = [];
  const dropped: string[] = [];
  const walk = (parentId: string, prefix: string) => {
    for (const row of byParent.get(parentId) ?? []) {
      if (row === index) continue;
      const path = `${prefix}${row.filename ?? row.id}`;
      if (row.fileType === DOCUMENT_FOLDER_TYPE) walk(row.id, `${path}/`);
      else if (row.fileId && !row.content) dropped.push(path);
      else files.push({ content: row.content ?? '', path });
    }
  };
  walk(bundleId, '');
  return { dropped, files, index };
};

/**
 * Moves Agent Signal's skill bundles — `skills/bundle` documents bound to an
 * agent through `agent_documents` — into the registry as that agent's own
 * skills, with the same name. Their runtime identifier,
 * `agent-skills:<name>`, stays the same, so pins and references keep working.
 * Each is written as the agent's creator, in the bundle's workspace.
 *
 * The legacy documents are left as they are. A bundle bound to several agents
 * becomes one skill per agent; a deleted binding is not moved. An agent that
 * already has a skill of that name keeps it (logged as a conflict). The
 * version records the bundle it came from, which a rerun checks to skip it.
 */
export const backfillAgentDocumentSkills = async (
  db: LobeChatDatabase,
  { batchSize, execute, limit, log = () => {} }: BackfillOptions,
): Promise<BackfillStats> => {
  const stats = emptyStats();
  let cursor = '';

  const skip = (reason: string, fields: Record<string, unknown>) => {
    countSkip(stats, reason);
    log({ event: 'skip', reason, store: STORE, ...fields });
  };

  for (;;) {
    const bundles = await db
      .select({
        createdAt: documents.createdAt,
        description: documents.description,
        filename: documents.filename,
        id: documents.id,
        metadata: documents.metadata,
        title: documents.title,
        userId: documents.userId,
        workspaceId: documents.workspaceId,
      })
      .from(documents)
      .where(
        and(
          gt(documents.id, cursor),
          eq(documents.fileType, SKILL_BUNDLE_FILE_TYPE),
          eq(documents.source, SKILL_MANAGEMENT_SOURCE),
          notTrashed,
        ),
      )
      .orderBy(asc(documents.id))
      .limit(batchSize);
    if (!bundles.length) break;
    cursor = bundles.at(-1)!.id;

    const bundleIds = bundles.map((bundle) => bundle.id);
    const [bindings, descendants] = await Promise.all([
      db
        .select({
          agentId: agentDocuments.agentId,
          agentUserId: agents.userId,
          documentId: agentDocuments.documentId,
        })
        .from(agentDocuments)
        .leftJoin(agents, eq(agents.id, agentDocuments.agentId))
        .where(and(inArray(agentDocuments.documentId, bundleIds), isNull(agentDocuments.deletedAt)))
        .orderBy(asc(agentDocuments.agentId)),
      loadDescendants(db, bundleIds),
    ]);

    for (const bundle of bundles) {
      stats.scanned++;
      const base = {
        documentId: bundle.id,
        name: bundle.filename,
        userId: bundle.userId,
        workspaceId: bundle.workspaceId,
      };
      const bound = bindings.filter((binding) => binding.documentId === bundle.id);
      const agentIds = bound.map((binding) => binding.agentId);
      if (!agentIds.length) {
        skip('unbound', base);
        continue;
      }

      let name: string;
      try {
        name = validateSkillName(bundle.filename ?? '');
      } catch {
        for (const agentId of agentIds) skip('invalidName', { ...base, agentId });
        continue;
      }

      const { dropped, files, index } = collectBundle(bundle.id, descendants);
      if (!index) {
        for (const agentId of agentIds) skip('missingIndex', { ...base, agentId });
        continue;
      }
      const { body, data } = splitSkillMd(index.content ?? '');
      if (!body) {
        for (const agentId of agentIds) skip('emptyBody', { ...base, agentId });
        continue;
      }
      const description =
        toSingleLine(data.description) ||
        toSingleLine(bundle.description) ||
        toSingleLine(index.metadata?.skill?.frontmatter?.description) ||
        toSingleLine(bundle.title) ||
        name;

      for (const { agentId, agentUserId } of bound) {
        if (limit !== undefined && stats.migrated >= limit) return stats;
        const fields = { ...base, agentId, agentUserId };
        if (!agentUserId) {
          skip('agentNotFound', fields);
          continue;
        }
        // The skill becomes part of the agent, so it is written as the agent's
        // creator — someone allowed to manage it — not as whoever wrote the
        // bundle: in a workspace that may be another member, whom the
        // registry would refuse. The bundle's workspace stays the scope; an
        // agent outside it is not found.
        const userId = agentUserId;
        const workspaceId = bundle.workspaceId ?? undefined;

        try {
          const existing = await new AgentSkillRegistryModel(db, userId, workspaceId).findOwned(
            agentId,
            { name },
          );
          if (existing) {
            if (await isMigratedFrom(db, existing.id, bundle.id)) {
              stats.alreadyMigrated++;
            } else {
              skip('nameTaken', { ...fields, skillId: existing.id });
            }
            continue;
          }

          if (dropped.length) log({ dropped, event: 'dropBinaryFiles', store: STORE, ...fields });

          if (!execute) {
            stats.migrated++;
            log({ event: 'plan', files: files.length, store: STORE, ...fields });
            continue;
          }

          const skill = await new SkillRegistryService(db, userId, workspaceId).createAgentSkill({
            agentId,
            body,
            description,
            files,
            name,
            note: 'Moved from the agent’s documents',
            origin: { agentId, kind: 'migration', sourceDocumentId: bundle.id },
          });
          stats.migrated++;
          log({ event: 'migrate', skillId: skill.id, store: STORE, ...fields });
        } catch (error) {
          if (error instanceof SkillRegistryError && error.code === 'NAME_TAKEN') {
            skip('nameTaken', fields);
          } else if (error instanceof SkillRegistryError && error.code === 'AGENT_NOT_FOUND') {
            // Deleted, trashed, or outside the bundle owner's scope; a rerun
            // after the agent is restored picks it up.
            skip('agentNotFound', fields);
          } else {
            stats.failed++;
            log({ error: errorMessage(error), event: 'fail', store: STORE, ...fields });
          }
        }
      }
    }

    log({ cursor, event: 'batch', execute, store: STORE, ...stats });
  }

  return stats;
};
