import type { SlidesProposalDecision } from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

type SlidesRouter = typeof lambdaClient.slides;

export type SlidesDeck = Awaited<ReturnType<SlidesRouter['get']['query']>>;
export type SlidesVersion = Awaited<ReturnType<SlidesRouter['listVersions']['query']>>[number];

class SlidesService {
  /** Any file id the deck ever had opens its latest version. */
  getDeck = (fileId: string) => lambdaClient.slides.get.query({ fileId });

  getProposalImages = (fileId: string, proposalId: string) =>
    lambdaClient.slides.getProposalImages.query({ fileId, proposalId });

  listVersions = (fileId: string) => lambdaClient.slides.listVersions.query({ fileId });

  rejectProposals = (fileId: string, ids: string[]) =>
    lambdaClient.slides.rejectProposals.mutate({ fileId, ids });

  restoreVersion = (params: { expectedFileId: string; version: number }) =>
    lambdaClient.slides.restoreVersion.mutate(params);

  save = (params: {
    decision?: SlidesProposalDecision;
    expectedFileId: string;
    fileId: string;
    sessionId?: string;
  }) => lambdaClient.slides.save.mutate(params);
}

export const slidesService = new SlidesService();
