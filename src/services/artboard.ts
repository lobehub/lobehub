import type {
  ArtboardCommentAnchor,
  ArtboardCommentThreadView,
  ArtboardItem,
} from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

export interface ArtboardView {
  artboard: ArtboardItem;
  fileBaseUrl: string | null;
}

export interface ArtboardFinalize {
  acceptanceId: string;
  artboard: ArtboardItem;
}

export interface ArtboardCommentInput {
  anchor?: ArtboardCommentAnchor;
  boardId?: string;
  clientId: string;
  content: string;
  groupId?: string;
  pageId?: string;
}

class ArtboardService {
  addComment = (id: string, input: ArtboardCommentInput) =>
    lambdaClient.artboard.addComment.mutate({ id, ...input });

  chooseBoard = (
    id: string,
    roundId: string,
    boardId: string,
  ): Promise<{ artboard: ArtboardItem }> =>
    lambdaClient.artboard.chooseBoard.mutate({ boardId, id, roundId });

  deliverComments = (id: string): Promise<ArtboardCommentThreadView[]> =>
    lambdaClient.artboard.deliverComments.mutate({ id });

  countUndeliveredComments = (id: string): Promise<number> =>
    lambdaClient.artboard.countUndeliveredComments.query({ id });

  finalize = (id: string, revision: number): Promise<ArtboardFinalize> =>
    lambdaClient.artboard.finalize.mutate({ id, revision });

  get = (id: string): Promise<ArtboardView> => lambdaClient.artboard.get.query({ id });

  /** `posted: false` when the board's conversation is not an Agent's run for a Channel. */
  postToChannel = (id: string, content: string, requestKey: string) =>
    lambdaClient.artboard.postToChannel.mutate({ content, id, requestKey });

  getConversation = (topicId: string) => lambdaClient.topic.getTopicDetail.query({ id: topicId });

  getPublish = (id: string) => lambdaClient.artboard.getPublish.query({ id });

  getRevision = (id: string) => lambdaClient.artboard.getRevision.query({ id });

  listByProject = (projectId: string) => lambdaClient.artboard.listByProject.query({ projectId });

  listRecent = (limit?: number, offset?: number) =>
    lambdaClient.artboard.listRecent.query({ limit, offset });

  listComments = (id: string): Promise<ArtboardCommentThreadView[]> =>
    lambdaClient.artboard.listComments.query({ id });

  publish = (id: string): Promise<{ url: string }> => lambdaClient.artboard.publish.mutate({ id });

  reopenComment = (commentId: string) => lambdaClient.artboard.reopenComment.mutate({ commentId });

  replyComment = (commentId: string, clientId: string, content: string) =>
    lambdaClient.artboard.replyComment.mutate({ clientId, commentId, content });

  resolveComment = (commentId: string) =>
    lambdaClient.artboard.resolveComment.mutate({ commentId });

  runAgentTool = (
    apiName: string,
    args: unknown,
    context: { agentId?: string; threadId?: string; topicId?: string },
  ) =>
    lambdaClient.artboard.runAgentTool.mutate({
      apiName,
      args: (args ?? {}) as Record<string, unknown>,
      context,
    });

  submitRound = (id: string, roundId: string): Promise<{ artboard: ArtboardItem }> =>
    lambdaClient.artboard.submitRound.mutate({ id, roundId });

  submitRounds = (
    id: string,
    roundIds: string[],
  ): Promise<{ artboard: ArtboardItem; submitted: number }> =>
    lambdaClient.artboard.submitRounds.mutate({ id, roundIds });

  unpublish = (id: string) => lambdaClient.artboard.unpublish.mutate({ id });
}

export const artboardService = new ArtboardService();
