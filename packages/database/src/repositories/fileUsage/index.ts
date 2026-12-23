import type { SQL } from 'drizzle-orm';
import { and, eq, exists, inArray, isNull, ne, sql } from 'drizzle-orm';

import {
  agentDocuments,
  agents,
  agentsFiles,
  agentsToSessions,
  channelMembers,
  channelMessageFiles,
  channelMessages,
  channels,
  documents,
  files,
  filesToSessions,
  generationBatches,
  generations,
  generationTopics,
  knowledgeBaseFiles,
  knowledgeBases,
  meetings,
  messages,
  messagesFiles,
  messageTTS,
  topics,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FILE_REFERENCES } from '../../utils/fileReferences';
import { notTrashed } from '../../utils/softDelete';
import {
  agentParentsVisibleTo,
  notChannelTopic,
  topicParentsVisibleTo,
} from '../../utils/topicVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';

/**
 * One place a file is used, named for the person looking at it: the topic a
 * message lives in rather than the message, the generation topic rather than
 * the generation. Several references inside one place count once, described
 * by the latest of them: `referencedAt` is when it was made (`null` where the
 * reference keeps no time), and a channel names who sent it.
 */
export type FileUsage =
  | {
      agentId: string | null;
      /** Slug of the topic's agent; `inbox` names the default agent when it has no title. */
      agentSlug: string | null;
      /** Name of the agent the topic belongs to. */
      agentTitle: string | null;
      groupId: string | null;
      id: string;
      kind: 'topic';
      referencedAt: Date | null;
      title: string | null;
    }
  | {
      id: string;
      kind: 'channel';
      referencedAt: Date | null;
      senderName: string | null;
      title: string;
    }
  | { id: string; kind: 'knowledgeBase'; referencedAt: Date | null; title: string }
  | { id: string; kind: 'agent'; referencedAt: Date | null; title: string | null }
  /** An agent whose documents hold the file; `id` is the agent, `documentId` its document. */
  | {
      documentId: string;
      id: string;
      kind: 'agentDocument';
      referencedAt: Date | null;
      title: string | null;
    }
  | {
      id: string;
      kind: 'generation';
      mediaType: string;
      referencedAt: Date | null;
      title: string | null;
    }
  | {
      id: string;
      kind: 'document';
      referencedAt: Date | null;
      sourceType: string;
      title: string | null;
    }
  | { id: string; kind: 'meeting'; referencedAt: Date | null; title: string };

export type FileUsageKind = FileUsage['kind'];

export interface FileUsageList {
  /**
   * Places that use the file but cannot be opened from here: another member's
   * private content, content in the recycle bin, or a kind the list does not
   * name (verification evidence, acceptance review marks).
   */
  hiddenCount: number;
  items: FileUsage[];
}

interface Place {
  fileId: string;
  usage: FileUsage;
  visible: boolean;
}

/** Reference tables a place query below covers; every other one counts as unnamed. */
const NAMED_REFERENCE_TABLES = new Set<unknown>([
  agentsFiles,
  channelMessageFiles,
  documents,
  filesToSessions,
  generations,
  knowledgeBaseFiles,
  meetings,
  messageTTS,
  messagesFiles,
]);

const placeKey = (place: Place) => `${place.fileId}|${place.usage.kind}|${place.usage.id}`;

/**
 * One entry per place; a place any of whose references is visible is visible,
 * and is described by its latest visible reference.
 */
const dedupe = (places: Place[]) => {
  const byKey = new Map<string, Place>();
  for (const place of places) {
    const key = placeKey(place);
    const seen = byKey.get(key);
    if (
      !seen ||
      (!seen.visible && place.visible) ||
      (seen.visible === place.visible &&
        (place.usage.referencedAt?.getTime() ?? 0) > (seen.usage.referencedAt?.getTime() ?? 0))
    )
      byKey.set(key, place);
  }
  return [...byKey.values()];
};

/** `true` when every predicate holds for the row; NULL from an outer join reads as false. */
const visibleWhen = (...predicates: (SQL | undefined)[]) => {
  const predicate = and(...predicates);
  return predicate ? sql<boolean>`COALESCE((${predicate}), false)` : sql<boolean>`true`;
};

/**
 * Where a file is used. Reads the reference tables of {@link FILE_REFERENCES}
 * and names each referencing place, so a person deciding whether a file is still
 * needed can open the place that uses it, and a delete can say what it breaks.
 *
 * A file's own mirror document (`documents.source_type = 'file'`) is the file
 * itself, not a use of it; it counts only through an agent whose documents hold it.
 */
export class FileUsageRepository {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private get scope() {
    return { userId: this.userId, workspaceId: this.workspaceId };
  }

  /** The places one file is used in that the caller can open, and how many others there are. */
  listUsages = async (fileId: string): Promise<FileUsageList> => {
    const [places, unnamed] = await Promise.all([
      this.findPlaces([fileId]),
      this.countUnnamedPlaces([fileId]),
    ]);
    const items = places.filter((place) => place.visible).map((place) => place.usage);

    return { hiddenCount: places.length - items.length + (unnamed.get(fileId) ?? 0), items };
  };

  /**
   * How many places use each file, visible to the caller or not, so a delete can
   * say what it breaks before it runs. Files no place uses are left out.
   */
  countUsages = async (fileIds: string[]): Promise<Record<string, number>> => {
    const ids = [...new Set(fileIds)];
    if (ids.length === 0) return {};

    const [places, unnamed] = await Promise.all([
      this.findPlaces(ids),
      this.countUnnamedPlaces(ids),
    ]);
    const counts: Record<string, number> = {};
    for (const place of places) counts[place.fileId] = (counts[place.fileId] ?? 0) + 1;
    for (const [fileId, extra] of unnamed) counts[fileId] = (counts[fileId] ?? 0) + extra;
    return counts;
  };

  /**
   * Each file's most recent place the caller can open, to say on a list row
   * where the file is used. Files used nowhere visible are left out.
   */
  latestVisibleUsages = async (fileIds: string[]): Promise<Record<string, FileUsage>> => {
    const ids = [...new Set(fileIds)];
    if (ids.length === 0) return {};

    const latest: Record<string, FileUsage> = {};
    for (const { fileId, usage, visible } of await this.findPlaces(ids)) {
      if (!visible) continue;
      const seen = latest[fileId];
      if (!seen || (usage.referencedAt?.getTime() ?? 0) > (seen.referencedAt?.getTime() ?? 0))
        latest[fileId] = usage;
    }
    return latest;
  };

  private findPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const groups = await Promise.all([
      this.topicPlaces(fileIds),
      this.channelPlaces(fileIds),
      this.knowledgeBasePlaces(fileIds),
      this.agentPlaces(fileIds),
      this.generationPlaces(fileIds),
      this.documentPlaces(fileIds),
      this.meetingPlaces(fileIds),
    ]);
    return dedupe(groups.flat());
  };

  /** Message attachments and TTS clips, by the topic their message lives in. */
  private topicPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const visible = visibleWhen(
      buildWorkspaceWhere(this.scope, topics),
      topicParentsVisibleTo(this.scope),
      notChannelTopic(),
      // Trashing one message keeps its attachment rows; the live topic no longer shows them.
      notTrashed(messages.isDeleted),
    );
    const columns = {
      agentId: topics.agentId,
      agentSlug: agents.slug,
      agentTitle: sql<string | null>`COALESCE(${agents.name}, ${agents.title})`,
      groupId: topics.groupId,
      messageId: messages.id,
      referencedAt: messages.createdAt,
      title: topics.title,
      topicId: topics.id,
      visible,
    };

    const [attachments, clips] = await Promise.all([
      this.db
        .select({ ...columns, fileId: messagesFiles.fileId })
        .from(messagesFiles)
        .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
        .leftJoin(topics, eq(topics.id, messages.topicId))
        .leftJoin(agents, eq(agents.id, topics.agentId))
        .where(inArray(messagesFiles.fileId, fileIds)),
      this.db
        .select({ ...columns, fileId: sql<string>`${messageTTS.fileId}` })
        .from(messageTTS)
        .innerJoin(messages, eq(messages.id, messageTTS.id))
        .leftJoin(topics, eq(topics.id, messages.topicId))
        .leftJoin(agents, eq(agents.id, topics.agentId))
        .where(inArray(messageTTS.fileId, fileIds)),
    ]);

    return [...attachments, ...clips].map((row) => ({
      fileId: row.fileId,
      usage: {
        agentId: row.agentId,
        agentSlug: row.agentSlug,
        agentTitle: row.agentTitle,
        groupId: row.groupId,
        // A message outside any topic is its own place, and has nowhere to open.
        id: row.topicId ?? `message:${row.messageId}`,
        kind: 'topic',
        referencedAt: row.referencedAt,
        title: row.title,
      },
      visible: !!row.topicId && row.visible,
    }));
  };

  /** Channel message attachments, by channel; open to the channel's current human members. */
  private channelPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const isMember = exists(
      this.db
        .select({ one: sql`1` })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, channels.id),
            eq(channelMembers.userId, this.userId),
            eq(channelMembers.actorType, 'user'),
            eq(channelMembers.status, 'active'),
          ),
        ),
    );
    const rows = await this.db
      .select({
        channelId: channels.id,
        fileId: channelMessageFiles.fileId,
        referencedAt: channelMessages.createdAt,
        senderName: sql<string | null>`COALESCE(${users.fullName}, ${users.username})`,
        title: channels.title,
        visible: visibleWhen(isMember, notTrashed(channels.isDeleted)),
      })
      .from(channelMessageFiles)
      .innerJoin(channelMessages, eq(channelMessages.id, channelMessageFiles.messageId))
      .innerJoin(channels, eq(channels.id, channelMessages.channelId))
      .leftJoin(users, eq(users.id, channelMessages.userId))
      .where(inArray(channelMessageFiles.fileId, fileIds));

    return rows.map((row) => ({
      fileId: row.fileId,
      usage: {
        id: row.channelId,
        kind: 'channel',
        referencedAt: row.referencedAt,
        senderName: row.senderName,
        title: row.title,
      },
      visible: row.visible,
    }));
  };

  private knowledgeBasePlaces = async (fileIds: string[]): Promise<Place[]> => {
    const rows = await this.db
      .select({
        fileId: knowledgeBaseFiles.fileId,
        id: knowledgeBases.id,
        referencedAt: knowledgeBaseFiles.createdAt,
        title: knowledgeBases.name,
        visible: visibleWhen(buildWorkspaceWhere(this.scope, knowledgeBases)),
      })
      .from(knowledgeBaseFiles)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeBaseFiles.knowledgeBaseId))
      .where(inArray(knowledgeBaseFiles.fileId, fileIds));

    return rows.map((row) => ({
      fileId: row.fileId,
      usage: {
        id: row.id,
        kind: 'knowledgeBase',
        referencedAt: row.referencedAt,
        title: row.title,
      },
      visible: row.visible,
    }));
  };

  /** Agent knowledge files, and files attached at the session level of an agent. */
  private agentPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const columns = {
      id: agents.id,
      title: sql<string | null>`COALESCE(${agents.name}, ${agents.title})`,
      visible: visibleWhen(
        buildWorkspaceWhere(this.scope, agents),
        agentParentsVisibleTo(this.scope),
      ),
    };

    const [knowledge, documentCopies, sessionFiles] = await Promise.all([
      this.db
        .select({ ...columns, fileId: agentsFiles.fileId, referencedAt: agentsFiles.createdAt })
        .from(agentsFiles)
        .innerJoin(agents, eq(agents.id, agentsFiles.agentId))
        .where(inArray(agentsFiles.fileId, fileIds)),
      // A file-sourced document in an agent's documents: its own copy
      // (`AgentDocumentsService.importFile`) or the mirror bound to it. Neither is a
      // page of its own, so the use is the agent's; other sources are document places.
      this.db
        .select({
          ...columns,
          documentId: agentDocuments.documentId,
          fileId: sql<string>`${documents.fileId}`,
          referencedAt: agentDocuments.createdAt,
        })
        .from(agentDocuments)
        .innerJoin(documents, eq(documents.id, agentDocuments.documentId))
        .innerJoin(agents, eq(agents.id, agentDocuments.agentId))
        .where(
          and(
            inArray(documents.fileId, fileIds),
            eq(documents.sourceType, 'file'),
            isNull(agentDocuments.deletedAt),
          ),
        ),
      this.db
        .select({
          ...columns,
          fileId: filesToSessions.fileId,
          // Session-level attachments keep no time of their own.
          referencedAt: sql<Date | null>`NULL`,
          sessionId: filesToSessions.sessionId,
        })
        .from(filesToSessions)
        .leftJoin(agentsToSessions, eq(agentsToSessions.sessionId, filesToSessions.sessionId))
        .leftJoin(agents, eq(agents.id, agentsToSessions.agentId))
        .where(inArray(filesToSessions.fileId, fileIds)),
    ]);

    return [
      ...[
        ...knowledge.map((row) => ({ ...row, sessionId: null as string | null })),
        ...sessionFiles,
      ].map((row): Place => ({
        fileId: row.fileId,
        usage: {
          id: row.id ?? `session:${row.sessionId}`,
          kind: 'agent',
          referencedAt: row.referencedAt,
          title: row.title,
        },
        visible: !!row.id && row.visible,
      })),
      ...documentCopies.map((row): Place => ({
        fileId: row.fileId,
        usage: {
          documentId: row.documentId,
          id: row.id,
          kind: 'agentDocument',
          referencedAt: row.referencedAt,
          title: row.title,
        },
        visible: row.visible,
      })),
    ];
  };

  /** Generated media, by the generation topic it was made in. */
  private generationPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const rows = await this.db
      .select({
        fileId: sql<string>`${generations.fileId}`,
        id: generationTopics.id,
        mediaType: generationTopics.type,
        referencedAt: generations.createdAt,
        title: generationTopics.title,
        visible: visibleWhen(
          buildWorkspaceWhere(this.scope, generationTopics),
          notTrashed(generationBatches.isDeleted),
          notTrashed(generations.isDeleted),
        ),
      })
      .from(generations)
      .innerJoin(generationBatches, eq(generationBatches.id, generations.generationBatchId))
      .innerJoin(generationTopics, eq(generationTopics.id, generationBatches.generationTopicId))
      .where(inArray(generations.fileId, fileIds));

    return rows.map((row) => ({
      fileId: row.fileId,
      usage: {
        id: row.id,
        kind: 'generation',
        mediaType: row.mediaType,
        referencedAt: row.referencedAt,
        title: row.title,
      },
      visible: row.visible,
    }));
  };

  /**
   * Pages and agent documents built on the file, and the page that owns it (an
   * image pasted into a page has no join row; its owner is the only link). A
   * file-sourced document is the file itself (its mirror, or an agent's copy
   * counted in {@link agentPlaces}).
   */
  private documentPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const columns = {
      id: documents.id,
      referencedAt: documents.createdAt,
      sourceType: documents.sourceType,
      title: sql<string | null>`COALESCE(${documents.title}, ${documents.filename})`,
      visible: visibleWhen(buildWorkspaceWhere(this.scope, documents)),
    };
    const [builtOn, owners] = await Promise.all([
      this.db
        .select({ ...columns, fileId: sql<string>`${documents.fileId}` })
        .from(documents)
        .where(and(inArray(documents.fileId, fileIds), ne(documents.sourceType, 'file'))),
      this.db
        .select({ ...columns, fileId: files.id })
        .from(files)
        .innerJoin(documents, eq(documents.id, files.ownerId))
        .where(and(inArray(files.id, fileIds), eq(files.ownerType, 'document'))),
    ]);

    return [...builtOn, ...owners].map((row) => ({
      fileId: row.fileId,
      usage: {
        id: row.id,
        kind: 'document',
        referencedAt: row.referencedAt,
        sourceType: row.sourceType,
        title: row.title,
      },
      visible: row.visible,
    }));
  };

  private meetingPlaces = async (fileIds: string[]): Promise<Place[]> => {
    const rows = await this.db
      .select({
        fileId: sql<string>`${meetings.audioFileId}`,
        id: meetings.id,
        referencedAt: meetings.createdAt,
        title: meetings.title,
        visible: visibleWhen(buildWorkspaceWhere(this.scope, meetings)),
      })
      .from(meetings)
      .where(inArray(meetings.audioFileId, fileIds));

    return rows.map((row) => ({
      fileId: row.fileId,
      usage: { id: row.id, kind: 'meeting', referencedAt: row.referencedAt, title: row.title },
      visible: row.visible,
    }));
  };

  /** References from tables no place query names, one place per row. */
  private countUnnamedPlaces = async (fileIds: string[]) => {
    const counts = new Map<string, number>();
    const unnamed = FILE_REFERENCES.filter(({ table }) => !NAMED_REFERENCE_TABLES.has(table));

    await Promise.all(
      unnamed.map(async ({ column, table }) => {
        const rows = await this.db
          .select({ fileId: sql<string>`${column}`, places: sql<number>`count(*)::int` })
          .from(table)
          .where(inArray(column, fileIds))
          .groupBy(column);
        for (const row of rows) {
          counts.set(row.fileId, (counts.get(row.fileId) ?? 0) + Number(row.places));
        }
      }),
    );
    return counts;
  };
}
