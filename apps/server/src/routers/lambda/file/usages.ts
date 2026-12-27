import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { DocumentModel } from '@/database/models/document';
import type { FileModel } from '@/database/models/file';
import { FileUsageRepository } from '@/database/repositories/fileUsage';
import { router } from '@/libs/trpc/lambda';

import { assertFileNotInRestrictedKnowledgeBase } from '../_helpers/knowledgeBaseAccess';
import { fileProcedure } from './procedures';

/** Most files one count request covers; a client splits a larger selection. */
export const MAX_USAGE_COUNT_IDS = 200;

const usageRepositoryOf = (ctx: {
  serverDB: ConstructorParameters<typeof FileUsageRepository>[0];
  userId: string;
  workspaceId?: string | null;
}) => new FileUsageRepository(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);

/**
 * The caller's files behind a selection of resource ids. The resource list
 * shows a parsed upload under its document id, and deleting that document also
 * deletes the file, so a document id stands for its backing file. Ids the caller
 * cannot reach are left out.
 */
export const resolveUsageFileIds = async (
  ctx: {
    documentModel: Pick<DocumentModel, 'findByIds'>;
    fileModel: Pick<FileModel, 'findByIds'>;
  },
  ids: string[],
): Promise<string[]> => {
  const found = new Set((await ctx.fileModel.findByIds(ids)).map((file) => file.id));
  const rest = ids.filter((id) => !found.has(id));
  if (rest.length === 0) return [...found];

  const backing = (await ctx.documentModel.findByIds(rest))
    .map((document) => document.fileId)
    .filter((fileId): fileId is string => !!fileId && !found.has(fileId));
  if (backing.length > 0) {
    for (const file of await ctx.fileModel.findByIds(backing)) found.add(file.id);
  }
  return [...found];
};

/**
 * Where files are used, so a person can open the place a file is used in before
 * deciding to keep it, and a delete can say what it breaks before it runs.
 */
export const usagesRouter = router({
  getFileUsages: fileProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const item = await ctx.fileModel.findById(input.id);
    if (!item) throw new TRPCError({ code: 'NOT_FOUND', message: 'File not found' });
    await assertFileNotInRestrictedKnowledgeBase(ctx, input.id);

    return usageRepositoryOf(ctx).listUsages(input.id);
  }),

  /**
   * Places using each file behind the given resource ids (file or document ids);
   * files the caller cannot reach are left out.
   */
  countFileUsages: fileProcedure
    .input(z.object({ ids: z.array(z.string()).max(MAX_USAGE_COUNT_IDS) }))
    .query(async ({ ctx, input }) => {
      const ids = [...new Set(input.ids)];
      if (ids.length === 0) return {};

      return usageRepositoryOf(ctx).countUsages(await resolveUsageFileIds(ctx, ids));
    }),
});
