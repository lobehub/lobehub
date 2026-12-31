import type {
  ArtboardToolFailure,
  ArtboardToolService,
  ArtboardToolSnapshot,
} from '@lobechat/builtin-tool-artboard';
import {
  agentShareFileAccessScope,
  type AgentShareVisitorContext,
  artboardFileChangesSchema,
  type ArtboardItem,
  type ArtboardOp,
  artboardOpSchema,
  isArtboardImagePath,
} from '@lobechat/types';
import debug from 'debug';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';

import { storeToolResultImage } from '../toolExecution/storeToolResultImage';
import type { ArtboardFileChanges, ArtboardFileContent } from './files';
import { type ArtboardContext, ArtboardService, ArtboardServiceError } from './index';

const log = debug('lobe-server:artboard-tool');

export interface ArtboardToolScope extends ArtboardContext {
  userId: string;
  /** Set when a visitor of a shared Agent runs it: the run then sees their boards only. */
  visitor?: Pick<AgentShareVisitorContext, 'shareId' | 'visitorScope' | 'visitorUserId'>;
  workspaceId?: string;
}

const opsSchema = z.array(artboardOpSchema);

const toSnapshot = (artboard: ArtboardItem): ArtboardToolSnapshot => ({
  content: artboard.content,
  description: artboard.description,
  id: artboard.id,
  phase: artboard.phase,
  projectId: artboard.projectId,
  revision: artboard.revision,
  taskId: artboard.taskId,
  title: artboard.title,
});

const parseOps = (ops: unknown[] | undefined): ArtboardOp[] => {
  const parsed = opsSchema.safeParse(ops ?? []);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues
    .map((issue) => `ops.${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new ArtboardServiceError('invalid', `The ops are malformed: ${issues}`);
};

const parseFiles = (files: unknown): ArtboardFileChanges => {
  const parsed = artboardFileChangesSchema.safeParse(files ?? {});
  if (parsed.success) return parsed.data;
  throw new ArtboardServiceError(
    'invalid',
    `The files are malformed: ${parsed.error.issues.map((issue) => `files.${issue.path.join('.')}: ${issue.message}`).join('; ')}. Each write is {path, content}, {path, fileRef} or {path, fromCanvas: {canvasId}}; each edit is {path, oldText, newText}.`,
  );
};

const toFiles = (rows: { hash: string; path: string; size: number }[]) =>
  rows.map(({ hash, path, size }) => ({ hash, path, size }));

const guard = async <T>(action: () => Promise<T>): Promise<T | ArtboardToolFailure> => {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ArtboardServiceError)) throw error;
    const at = error.data.opIndex === undefined ? '' : ` (op ${error.data.opIndex})`;
    return { code: error.code, message: `${error.message}${at}`, ok: false };
  }
};

export const createArtboardToolService = (
  db: LobeChatDatabase,
  scope: ArtboardToolScope,
): ArtboardToolService => {
  const { userId, visitor, workspaceId, ...context } = scope;
  // The run executes as the Agent's owner, so without a conversation to tie it to there is no
  // telling whose board this is; and what a visitor pays for belongs to the visitor's account.
  if (visitor && (!context.topicId || visitor.visitorScope))
    throw new Error('Artboards are not available in this conversation.');
  const provenance = visitor && {
    shareId: visitor.shareId,
    visitorUserId: visitor.visitorUserId,
  };
  const service = new ArtboardService(db, userId, workspaceId, {
    accessScope: provenance && agentShareFileAccessScope(provenance),
    context,
  });

  /** Artboard files are private, so the model and its tools get a stored copy of an image. */
  const storeImage = async ({ bytes, content, contentType, path }: ArtboardFileContent) => {
    if (content !== undefined || !isArtboardImagePath(path)) return;
    try {
      return await storeToolResultImage({
        agentShare: provenance,
        buffer: Buffer.from(bytes),
        filename: path.split('/').pop()!,
        mediaType: contentType,
        serverDB: db,
        userId,
        workspaceId,
      });
    } catch (error) {
      // Over quota, say: the read still answers, and names the way to get the file.
      log('could not store image %s: %O', path, error);
    }
  };

  return {
    askQuestion: ({ id, ...question }) =>
      guard(async () => ({
        commentId: (await service.askQuestion(id, question)).id,
        ok: true as const,
      })),
    create: (params) =>
      guard(async () => {
        const result = await service.create(
          {
            description: params.description,
            files: parseFiles(params.files),
            ops: parseOps(params.ops),
            taskId: params.taskId,
            title: params.title,
          },
          context,
        );
        return {
          artboard: toSnapshot(result.artboard),
          changedIds: result.changedIds,
          changedPaths: result.changedPaths,
          ok: true as const,
          task: result.task ? { identifier: result.task.identifier } : null,
        };
      }),
    list: () =>
      guard(async () => ({
        artboards: (await service.list(context)).map((artboard) => ({
          id: artboard.id,
          phase: artboard.phase,
          revision: artboard.revision,
          taskId: artboard.taskId,
          title: artboard.title,
        })),
        ok: true as const,
      })),
    listComments: (params) =>
      guard(async () => ({
        ok: true as const,
        threads: await service.takeUndeliveredComments(params.id),
      })),
    read: (params) =>
      guard(async () => {
        const [result, files] = await Promise.all([
          service.read(params.id),
          service.listFiles(params.id),
        ]);
        return { artboard: toSnapshot(result.artboard), files: toFiles(files), ok: true as const };
      }),
    readFile: (params) =>
      guard(async () => {
        const file = await service.readFile(params.id, params.path);
        return {
          content: file.content ?? null,
          contentType: file.contentType,
          image: await storeImage(file),
          ok: true as const,
          path: file.path,
          size: file.bytes.byteLength,
        };
      }),
    replyComment: (params) =>
      guard(async () => {
        const reply = await service.replyComment(params.commentId, { content: params.content });
        return { commentId: reply.id, ok: true as const, resolvedThread: reply.resolvedThread };
      }),
    resolveComment: (params) =>
      guard(async () => ({
        commentId: (await service.resolveComment(params.commentId)).id,
        ok: true as const,
      })),
    update: (params) =>
      guard(async () => {
        const result = await service.update(
          params.id,
          params.revision,
          parseOps(params.ops),
          parseFiles(params.files),
        );
        return {
          artboard: toSnapshot(result.artboard),
          changedIds: result.changedIds,
          changedPaths: result.changedPaths,
          ok: true as const,
        };
      }),
    writeFiles: ({ id, ...files }) =>
      guard(async () => {
        const { artboard, files: paths } = await service.writeFiles(id, parseFiles(files));
        const { description, projectId, title } = artboard;
        return { artboard: { description, id, projectId, title }, ok: true as const, paths };
      }),
  };
};
