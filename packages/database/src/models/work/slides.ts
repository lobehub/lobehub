import type {
  SlidesProposal,
  SlidesProposalDecision,
  SlidesWorkMetadata,
  WorkItem,
  WorkMetadata,
  WorkVersionItem,
  WorkVersionMetadata,
} from '@lobechat/types';
import { and, desc, eq, exists, ilike, inArray, or, sql } from 'drizzle-orm';

import { files } from '../../schemas/file';
import { works, workVersions } from '../../schemas/work';
import type { LobeChatDatabase } from '../../type';
import { type WorkContext, workOwnership } from './context';
import type { WorkVersionEventParams } from './internal';
import { registerWorkVersion } from './writes';

/**
 * A deck is an ordinary `file` Work: its versions are PowerPoint files, whoever
 * made them (a sandbox run, the slides tool, or the user in the editor). This
 * module adds what editing one needs — finding the Work behind any of its
 * files, saving over the version that was opened, and the agent edits that wait
 * for the user in `works.metadata.slides`.
 */

export const SLIDES_TOOL_IDENTIFIER = 'lobe-slides';

const MAX_PENDING_PROPOSALS = 20;
const MAX_DECIDED_PROPOSALS = 20;
const MAX_REPLACED_FILE_IDS = 200;

/** Somebody saved the deck after the caller opened it. */
export class SlidesVersionConflictError extends Error {
  constructor() {
    super('The deck changed since it was opened');
    this.name = 'SlidesVersionConflictError';
  }
}

export class SlidesProposalLimitError extends Error {
  constructor() {
    super(`A deck holds at most ${MAX_PENDING_PROPOSALS} undecided changes`);
    this.name = 'SlidesProposalLimitError';
  }
}

export interface SlidesWorkWithVersion {
  /**
   * File of version 1. It stays for good, unlike the files an editing session
   * replaces, so this is the id to hand to an agent or keep in a message.
   */
  originFileId: string;
  version: WorkVersionItem;
  work: WorkItem & { metadata: WorkMetadata | null };
}

export interface SlidesFileRef {
  fileId: string;
  mimeType: string;
  name: string;
  size: number;
  url?: string;
}

const fileIdOf = sql`${workVersions.metadata} ->> 'fileId'`;

const slidesRow = {
  originFileId: sql<string>`(
    select origin.metadata ->> 'fileId' from ${workVersions} as origin
    where origin.work_id = ${works.id} order by origin.version limit 1
  )`,
  version: workVersions,
  work: works,
};

const currentSlidesRow = async (ctx: WorkContext, workId: string) => {
  const [row] = await ctx.db
    .select(slidesRow)
    .from(works)
    .innerJoin(workVersions, eq(workVersions.id, works.currentVersionId))
    .where(and(workOwnership(ctx), eq(works.type, 'file'), eq(works.id, workId)))
    .limit(1);
  return row as SlidesWorkWithVersion | undefined;
};

/** The Work any of a deck's files belongs to, with its current version. */
export const findSlidesWorkByFileId = async (
  ctx: WorkContext,
  fileId: string,
): Promise<SlidesWorkWithVersion | null> => {
  const [row] = await ctx.db
    .select(slidesRow)
    .from(works)
    .innerJoin(workVersions, eq(workVersions.id, works.currentVersionId))
    .where(
      and(
        workOwnership(ctx),
        eq(works.type, 'file'),
        or(
          exists(
            ctx.db
              .select({ id: sql`1` })
              .from(sql`${workVersions} as deck_versions`)
              .where(
                sql`deck_versions.work_id = ${works.id} and deck_versions.metadata ->> 'fileId' = ${fileId}`,
              ),
          ),
          sql`${works.metadata} -> 'slides' -> 'replacedFileIds' @> ${JSON.stringify([fileId])}::jsonb`,
        ),
      ),
    )
    // One upload can back several Works; the one edited last is the live deck.
    .orderBy(desc(works.updatedAt), desc(works.id))
    .limit(1);
  return (row as SlidesWorkWithVersion | undefined) ?? null;
};

export const listSlidesWorks = async (
  ctx: WorkContext,
  params: { limit?: number; publicOnly?: boolean; topicId?: string | null },
): Promise<SlidesWorkWithVersion[]> => {
  const rows = await ctx.db
    .select(slidesRow)
    .from(works)
    .innerJoin(workVersions, eq(workVersions.id, works.currentVersionId))
    .where(
      and(
        workOwnership(ctx),
        eq(works.type, 'file'),
        eq(works.userId, ctx.userId),
        ilike(works.identifier, '%.pptx'),
        params.publicOnly ? eq(works.visibility, 'public') : undefined,
        sql`coalesce(${fileIdOf}, '') <> ''`,
      ),
    )
    .orderBy(
      ...(params.topicId
        ? [desc(sql`coalesce(${works.originTopicId} = ${params.topicId}, false)`)]
        : []),
      desc(works.updatedAt),
    )
    .limit(params.limit ?? 20);
  return rows as SlidesWorkWithVersion[];
};

const versionMetadata = (file: SlidesFileRef, filePath?: string): WorkVersionMetadata => ({
  fileId: file.fileId,
  filePath: filePath ?? file.name,
  fileSize: file.size,
  fileUrl: file.url,
  mimeType: file.mimeType,
});

/**
 * Give an uploaded deck its Work, with the upload itself as version 1, so the
 * original stays in the history once somebody edits it.
 */
export const ensureSlidesWork = async (
  ctx: WorkContext,
  params: { file: SlidesFileRef; visibility?: 'private' | 'public' },
): Promise<SlidesWorkWithVersion> => {
  const { file } = params;
  const existing = await findSlidesWorkByFileId(ctx, file.fileId);
  if (existing) return existing;

  const work = await registerWorkVersion(
    ctx,
    {
      resourceId: `slides:${file.fileId}`,
      resourceType: 'file',
      type: 'file',
      userId: ctx.userId,
      visibility: params.visibility ?? 'private',
    },
    {
      changeType: 'created',
      toolCallId: 'slides:origin',
      toolIdentifier: SLIDES_TOOL_IDENTIFIER,
      toolName: 'openSlides',
    },
    () => ({
      display: {
        description: file.name,
        identifier: file.name,
        title: file.name,
        url: file.url ?? null,
      },
      metadata: versionMetadata(file),
    }),
  );
  return (await currentSlidesRow(ctx, work.id))!;
};

const settle = (
  slides: SlidesWorkMetadata | undefined,
  decision: SlidesProposalDecision,
): SlidesProposal[] => {
  const accepted = new Set(decision.accepted);
  const rejected = new Set(decision.rejected);
  const resolvedAt = new Date().toISOString();
  const proposals = (slides?.proposals ?? []).map((proposal) => {
    if (proposal.status !== 'pending') return proposal;
    const status = accepted.has(proposal.id)
      ? ('accepted' as const)
      : rejected.has(proposal.id)
        ? ('rejected' as const)
        : undefined;
    return status ? { ...proposal, changes: [], edits: [], resolvedAt, status } : proposal;
  });
  const decided = proposals.filter((proposal) => proposal.status !== 'pending');
  const dropped = new Set(decided.slice(0, -MAX_DECIDED_PROPOSALS).map(({ id }) => id));
  return proposals.filter(({ id }) => !dropped.has(id));
};

/** Every file the deck's history names, whoever may see the deck. */
const versionFileIds = async (ctx: WorkContext, workId: string): Promise<string[]> => {
  const rows = await ctx.db
    .select({ fileId: sql<string | null>`${fileIdOf}` })
    .from(workVersions)
    .where(eq(workVersions.workId, workId));
  return rows.flatMap(({ fileId }) => fileId ?? []);
};

const lockSlidesWork = async (ctx: WorkContext, workId: string) => {
  const [locked] = await ctx.db
    .select()
    .from(works)
    .where(
      and(
        workOwnership(ctx),
        eq(works.id, workId),
        eq(works.type, 'file'),
        // Members can read a shared deck; only its owner changes it.
        eq(works.userId, ctx.userId),
      ),
    )
    .for('update');
  if (!locked) throw new Error(`Slides Work ${workId} was not found`);
  return locked;
};

const writeSlidesMetadata = (ctx: WorkContext, workId: string, slides: SlidesWorkMetadata) =>
  ctx.db
    .update(works)
    .set({
      metadata: sql`coalesce(${works.metadata}, '{}'::jsonb) || jsonb_build_object('slides', ${JSON.stringify(slides)}::jsonb)`,
    })
    .where(eq(works.id, workId));

const inTransaction = <T>(ctx: WorkContext, run: (txCtx: WorkContext) => Promise<T>): Promise<T> =>
  ctx.db.transaction((tx) => run({ ...ctx, db: tx as LobeChatDatabase }));

export interface SaveSlidesFileParams {
  /** Proposals the saved file already carries out, or that the user turned down. */
  decision?: SlidesProposalDecision;
  /** File the edit started from; the save is refused when it is no longer current. */
  expectedFileId: string;
  file: SlidesFileRef;
  provenance?: Partial<
    Pick<
      WorkVersionEventParams,
      'agentId' | 'messageId' | 'rootOperationId' | 'threadId' | 'toolCallId' | 'topicId'
    >
  >;
  /**
   * One stay in the editor. Its saves share a version, so autosave does not
   * fill the history; the file a later save replaces is returned for cleanup.
   */
  sessionId?: string;
  toolName: string;
  workId: string;
}

export const saveSlidesFile = async (
  ctx: WorkContext,
  params: SaveSlidesFileParams,
): Promise<SlidesWorkWithVersion & { replacedFileId?: string }> =>
  inTransaction(ctx, async (txCtx) => {
    const locked = await lockSlidesWork(txCtx, params.workId);
    const current = (await currentSlidesRow(txCtx, params.workId))!;
    const currentFileId = current.version.metadata?.fileId;
    // A retried save whose first answer was lost.
    if (currentFileId === params.file.fileId) return current;

    const slides = locked.metadata?.slides;
    const sessionPrefix = params.sessionId && `slides-session:${params.sessionId}:`;
    const sameSession = !!sessionPrefix && !!current.version.toolCallId?.startsWith(sessionPrefix);
    // One session saves in order, so what it stored last may be replaced even
    // when the answer to that save, and with it the new file id, got lost.
    if (currentFileId !== params.expectedFileId && !sameSession)
      throw new SlidesVersionConflictError();
    // An old save that arrives late must not come back over a newer one.
    const known = new Set([
      ...(slides?.replacedFileIds ?? []),
      ...(await versionFileIds(txCtx, locked.id)),
    ]);
    if (known.has(params.file.fileId)) throw new SlidesVersionConflictError();

    const metadata = versionMetadata(params.file, current.version.metadata?.filePath);

    if (sameSession) {
      await txCtx.db
        .update(workVersions)
        .set({ metadata, url: params.file.url ?? null })
        .where(eq(workVersions.id, current.version.id));
      await txCtx.db
        .update(works)
        .set({ updatedAt: new Date(), url: params.file.url ?? null })
        .where(eq(works.id, locked.id));
    } else {
      await registerWorkVersion(
        txCtx,
        {
          resourceId: locked.resourceId!,
          resourceType: 'file',
          type: 'file',
          userId: locked.userId,
          visibility: locked.visibility,
        },
        {
          ...params.provenance,
          changeType: 'updated',
          // The file id keeps the key new when somebody else saved in between.
          toolCallId: sessionPrefix
            ? `${sessionPrefix}${params.file.fileId}`
            : params.provenance?.toolCallId,
          toolIdentifier: SLIDES_TOOL_IDENTIFIER,
          toolName: params.toolName,
        },
        () => ({
          display: {
            description: locked.description,
            identifier: locked.identifier,
            title: locked.title,
            url: params.file.url ?? null,
          },
          metadata,
        }),
      );
    }

    await writeSlidesMetadata(txCtx, locked.id, {
      proposals: settle(slides, params.decision ?? {}),
      replacedFileIds: sameSession
        ? [...(slides?.replacedFileIds ?? []), currentFileId!].slice(-MAX_REPLACED_FILE_IDS)
        : slides?.replacedFileIds,
    });

    const saved = (await currentSlidesRow(txCtx, locked.id))!;
    return sameSession ? { ...saved, replacedFileId: currentFileId } : saved;
  });

/** Store agent edits for the user to review. */
export const putSlidesProposal = async (
  ctx: WorkContext,
  workId: string,
  proposal: SlidesProposal,
): Promise<void> =>
  inTransaction(ctx, async (txCtx) => {
    const locked = await lockSlidesWork(txCtx, workId);
    const slides = locked.metadata?.slides;
    const proposals = slides?.proposals ?? [];
    if (proposals.some(({ id }) => id === proposal.id)) return;
    if (proposals.filter(({ status }) => status === 'pending').length >= MAX_PENDING_PROPOSALS) {
      throw new SlidesProposalLimitError();
    }
    await writeSlidesMetadata(txCtx, workId, { ...slides, proposals: [...proposals, proposal] });
  });

/** Record decisions that leave the file as it is, i.e. rejections. */
export const decideSlidesProposals = async (
  ctx: WorkContext,
  workId: string,
  decision: SlidesProposalDecision,
): Promise<SlidesProposal[]> =>
  inTransaction(ctx, async (txCtx) => {
    const locked = await lockSlidesWork(txCtx, workId);
    const proposals = settle(locked.metadata?.slides, decision);
    await writeSlidesMetadata(txCtx, workId, { ...locked.metadata?.slides, proposals });
    return proposals;
  });

/** Files of a deck the caller owns, to clean up once its Work is deleted. */
export const listSlidesFileIds = async (ctx: WorkContext, workId: string): Promise<string[]> => {
  const current = await currentSlidesRow(ctx, workId);
  return current?.work.userId === ctx.userId ? versionFileIds(ctx, workId) : [];
};

/** Whether a version of any Work, in whatever scope, still names the file. */
export const isWorkVersionFile = async (ctx: WorkContext, fileId: string): Promise<boolean> => {
  const [row] = await ctx.db
    .select({ id: workVersions.id })
    .from(workVersions)
    .innerJoin(works, eq(works.id, workVersions.workId))
    .where(and(eq(works.userId, ctx.userId), sql`${fileIdOf} = ${fileId}`))
    .limit(1);
  return !!row;
};

/**
 * A deck is shared or private as a whole: carry the visibility somebody set on
 * one of its files over to its Work and every other version.
 */
export const setSlidesVisibility = async (
  ctx: WorkContext,
  fileId: string,
  visibility: 'private' | 'public',
): Promise<void> => {
  const deck = await findSlidesWorkByFileId(ctx, fileId);
  if (!deck || deck.work.userId !== ctx.userId) return;
  // Other file Works, e.g. a sandbox export, keep the visibility of their own.
  if (deck.version.toolIdentifier !== SLIDES_TOOL_IDENTIFIER && !deck.work.metadata?.slides) return;
  await inTransaction(ctx, async (txCtx) => {
    const locked = await lockSlidesWork(txCtx, deck.work.id);
    await txCtx.db.update(works).set({ visibility }).where(eq(works.id, locked.id));
    await txCtx.db
      .update(files)
      .set({ visibility })
      .where(
        and(
          eq(files.userId, ctx.userId),
          inArray(files.id, await versionFileIds(txCtx, locked.id)),
        ),
      );
  });
};
