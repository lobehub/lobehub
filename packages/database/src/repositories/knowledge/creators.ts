import type { FileUploader, ResourceCreatorAgent, ResourceCreators } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import { and, eq, inArray, isNotNull, type SQL, sql } from 'drizzle-orm';

import { agents, users, works, workVersions } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { notAgentShareFile, WORK_FILE_SOURCES } from '../../utils/fileVisibility';
import { agentAvatarSql, agentTitleSql } from '../../utils/inboxAgent';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { d, f } from './tables';

interface CreatorScope {
  userId: string;
  workspaceId?: string;
}

interface CreatorRow {
  createdByAgentId?: string | null;
  creatorAgent?: ResourceCreatorAgent | null;
  fileId?: string | null;
  sourceType: 'document' | 'file';
}

/** The file a Work version stored. */
const versionFileId = sql<string>`${workVersions.metadata} ->> 'fileId'`;

/**
 * The agent a delivered file is credited to: the one whose run made the Work,
 * so a user's later edit in the editor does not take it over. A file whose Work
 * names no agent counts as the user's.
 */
const workAgentId = sql<string>`COALESCE(${works.originAgentId}, ${workVersions.agentId})`;

/**
 * Which agent made a listed resource. Pages carry it themselves
 * (`documents.created_by_agent_id`); files do not, and only a file an agent
 * delivered as a Work has one.
 */
export class CreatorQueries {
  constructor(
    private db: LobeChatDatabase,
    private scope: CreatorScope,
  ) {}

  /** Current files of the scope's file Works that name an agent. */
  private deliveredFiles = (extra?: SQL) =>
    this.db
      .select({ agentId: workAgentId.as('agent_id'), fileId: versionFileId.as('file_id') })
      .from(works)
      .innerJoin(workVersions, eq(workVersions.id, works.currentVersionId))
      .where(
        and(
          buildWorkspaceWhere(this.scope, works),
          eq(works.type, 'file'),
          notAgentShareFile(works.metadata),
          isNotNull(workAgentId),
          extra,
        ),
      );

  /** Whether an agent (or this one) delivered the file `f`. Never NULL, so it can be negated. */
  deliveredByAgent = (agentId?: string): SQL => {
    const delivered = this.deliveredFiles(
      and(isNotNull(versionFileId), agentId ? eq(workAgentId, agentId) : undefined),
    ).as('delivered');

    return sql`COALESCE(${and(
      inArray(f.source, WORK_FILE_SOURCES),
      inArray(f.id, this.db.select({ id: delivered.fileId }).from(delivered)),
    )}, false)`;
  };

  /** Fill in `creatorAgent` for a page of rows. */
  attachAgents = async <T extends CreatorRow>(items: T[]): Promise<T[]> => {
    const fileIds = items.flatMap((item) =>
      item.sourceType === 'file' && !item.createdByAgentId && item.fileId ? [item.fileId] : [],
    );
    const delivered =
      fileIds.length > 0 ? await this.deliveredFiles(inArray(versionFileId, fileIds)) : [];
    const agentByFile = new Map(delivered.map((row) => [row.fileId, row.agentId]));

    const agentIdOf = (item: T) =>
      item.createdByAgentId ??
      (item.sourceType === 'file' && item.fileId ? agentByFile.get(item.fileId) : undefined);
    const agentsById = await this.findAgents(items.flatMap((item) => agentIdOf(item) ?? []));

    return items.map((item) => {
      const agentId = agentIdOf(item);
      return {
        ...item,
        creatorAgent: agentId ? (agentsById.get(agentId) ?? { id: agentId, name: null }) : null,
      };
    });
  };

  /**
   * Everyone who made something among the documents `d` and files `f` these conditions keep.
   * `backingPageWhere` is for listings that show a page through its file row: it
   * keeps the pages `d` whose agent counts as the file's.
   */
  list = async ({
    backingPageWhere,
    documentWhere,
    fileWhere,
  }: {
    backingPageWhere?: SQL;
    documentWhere?: SQL;
    fileWhere?: SQL;
  }): Promise<ResourceCreators> => {
    const delivered = this.deliveredFiles().as('delivered');
    const [fromDocuments, fromBackingPages, fromFiles, fileOwners] = await Promise.all([
      this.db
        .selectDistinct({ agentId: d.createdByAgentId, userId: d.userId })
        .from(d)
        .where(documentWhere),
      backingPageWhere
        ? this.db
            .selectDistinct({ agentId: d.createdByAgentId })
            .from(f)
            .innerJoin(d, eq(d.fileId, f.id))
            .where(and(isNotNull(d.createdByAgentId), backingPageWhere, fileWhere))
        : Promise.resolve([]),
      this.db
        .selectDistinct({ agentId: delivered.agentId })
        .from(f)
        .innerJoin(delivered, eq(delivered.fileId, f.id))
        .where(and(inArray(f.source, WORK_FILE_SOURCES), fileWhere)),
      // A personal scope has one member; only a workspace needs its owners listed.
      this.scope.workspaceId
        ? this.db.selectDistinct({ userId: f.userId }).from(f).where(fileWhere)
        : Promise.resolve([]),
    ]);

    const agentsById = await this.findAgents(
      [...fromDocuments, ...fromBackingPages, ...fromFiles].flatMap(({ agentId }) => agentId ?? []),
    );
    const members = await this.findUsers(
      this.scope.workspaceId ? [...fromDocuments, ...fileOwners].map(({ userId }) => userId) : [],
    );

    const byName = (a: { name: string | null }, b: { name: string | null }) =>
      (a.name ?? '').localeCompare(b.name ?? '');
    // Deleted agents are left out: nothing could tell two of them apart in a menu.
    return { agents: [...agentsById.values()].toSorted(byName), users: members };
  };

  /** Agents the caller may see. Another member's private agent stays unnamed. */
  private findAgents = async (ids: string[]): Promise<Map<string, ResourceCreatorAgent>> => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();

    const rows = await this.db
      .select({
        avatar: agentAvatarSql(),
        backgroundColor: agents.backgroundColor,
        id: agents.id,
        name: agents.name,
        title: agentTitleSql(),
      })
      .from(agents)
      .where(and(inArray(agents.id, unique), buildWorkspaceWhere(this.scope, agents)));

    return new Map(
      rows.map(({ avatar, backgroundColor, id, name, title }) => [
        id,
        // An agent without any label is still there: the empty name tells it from a deleted one.
        { avatar, backgroundColor, id, name: agentDisplayName({ name, title }, '') },
      ]),
    );
  };

  private findUsers = async (ids: string[]): Promise<FileUploader[]> => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];

    return this.db
      .select({
        avatar: users.avatar,
        fullName: users.fullName,
        id: users.id,
        username: users.username,
      })
      .from(users)
      .where(inArray(users.id, unique));
  };
}
