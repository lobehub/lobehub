import type { FileOwnerType } from '@lobechat/types';
import { and, desc, eq, isNotNull, lt, ne, or, sql, sum } from 'drizzle-orm';

import { files } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { notAgentShareFile } from '../../utils/fileVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';
import type { FileUsage } from '../fileUsage';

/**
 * What 附件与生成 lists by: `all`, a tab's owner type, or `other` (recordings,
 * evidence, skills…), which has no tab and shows as a section under `all`.
 */
export const ATTACHMENT_CATEGORIES = [
  'all',
  'chat',
  'channel',
  'document',
  'avatar',
  'generation',
  'other',
] as const;
export type AttachmentCategory = (typeof ATTACHMENT_CATEGORIES)[number];

const CATEGORY_OWNER_TYPE: Record<Exclude<AttachmentCategory, 'all'>, FileOwnerType> = {
  avatar: 'avatar',
  channel: 'channel_message',
  chat: 'message',
  document: 'document',
  generation: 'generation',
  other: 'other',
};

export interface AttachmentItem {
  createdAt: Date;
  fileType: string;
  id: string;
  name: string;
  /** The object behind an `avatar` or `other` owner (agent, workspace, meeting…). */
  ownerKind: string | null;
  ownerType: FileOwnerType;
  size: number;
  /** Storage key; the router turns it into an access URL. */
  url: string;
}

/** A row as the attachments list returns it: with an access URL and the place it is used in. */
export interface AttachmentListItem extends AttachmentItem {
  /** Its most recent place the caller can open; `null` when there is none. */
  place: FileUsage | null;
}

export interface AttachmentPage {
  items: AttachmentItem[];
  /** Pass back as `cursor` for the next page; `null` on the last page. */
  nextCursor: string | null;
}

export type AttachmentCounts = Record<AttachmentCategory, { count: number; size: number }>;

/** A page cursor: `createdAt` milliseconds, then the id that breaks ties. */
export const ATTACHMENT_CURSOR_PATTERN = /^(\d+):(.+)$/;

const encodeCursor = (item: AttachmentItem) => `${item.createdAt.getTime()}:${item.id}`;

const decodeCursor = (cursor: string) => {
  const match = ATTACHMENT_CURSOR_PATTERN.exec(cursor);
  if (!match) throw new Error(`Malformed attachment cursor: ${cursor}`);
  return { createdAt: new Date(Number(match[1])), id: match[2] };
};

/**
 * The caller's own files that belong to some object rather than to their
 * library: chat and Channel attachments, page images, avatars and covers,
 * generated media. Only files the caller uploaded are listed, as storage quota
 * counts them, so nobody sees another member's attachments here.
 */
export class FileAttachmentRepository {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
  }

  private scope = () =>
    and(
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files),
      eq(files.userId, this.userId),
      isNotNull(files.ownerType),
      ne(files.ownerType, 'library'),
      notAgentShareFile(files.metadata),
    );

  /**
   * Newest first; a category narrows to one owner type. Ordered and paged on
   * `created_at` truncated to milliseconds, the precision the cursor carries:
   * rows written in one transaction differ only below it.
   */
  list = async ({
    category = 'all',
    cursor,
    limit,
  }: {
    category?: AttachmentCategory;
    cursor?: string;
    limit: number;
  }): Promise<AttachmentPage> => {
    const after = cursor ? decodeCursor(cursor) : undefined;
    const createdAtMs = sql`date_trunc('milliseconds', ${files.createdAt})`;
    const rows = await this.db
      .select({
        createdAt: files.createdAt,
        fileType: files.fileType,
        id: files.id,
        name: files.name,
        ownerKind: sql<string | null>`${files.metadata}->>'ownerKind'`,
        ownerType: sql<FileOwnerType>`${files.ownerType}`,
        size: files.size,
        url: files.url,
      })
      .from(files)
      .where(
        and(
          this.scope(),
          category === 'all' ? undefined : eq(files.ownerType, CATEGORY_OWNER_TYPE[category]),
          after
            ? or(
                lt(createdAtMs, after.createdAt),
                and(eq(createdAtMs, after.createdAt), lt(files.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(createdAtMs), desc(files.id))
      .limit(limit + 1);

    const items = rows.slice(0, limit);
    return {
      items,
      nextCursor: rows.length > limit ? encodeCursor(items.at(-1)!) : null,
    };
  };

  /** How many attachments each tab holds and how much storage they take. */
  counts = async (): Promise<AttachmentCounts> => {
    const rows = await this.db
      .select({
        count: sql<number>`count(*)::int`,
        ownerType: sql<FileOwnerType>`${files.ownerType}`,
        size: sql<number>`${sum(files.size)}::bigint`,
      })
      .from(files)
      .where(this.scope())
      .groupBy(files.ownerType);

    const byType = new Map(
      rows.map((row) => [row.ownerType, { count: row.count, size: Number(row.size) }]),
    );
    const of = (category: Exclude<AttachmentCategory, 'all'>) =>
      byType.get(CATEGORY_OWNER_TYPE[category]) ?? { count: 0, size: 0 };

    return {
      all: [...byType.values()].reduce(
        (total, entry) => ({ count: total.count + entry.count, size: total.size + entry.size }),
        { count: 0, size: 0 },
      ),
      avatar: of('avatar'),
      channel: of('channel'),
      chat: of('chat'),
      document: of('document'),
      generation: of('generation'),
      other: of('other'),
    };
  };
}
