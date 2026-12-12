import { PROJECT_CREATOR_TRANSFER_FIRST, PROJECT_PRIVATE_TRANSFER } from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';

import { useClientDataSWR } from '@/libs/swr';
import { projectReviewKeys } from '@/libs/swr/projectReviewKeys';
import { projectReviewService } from '@/services/projectReview';

export const useProjectSites = (projectId: string | null, config?: { refreshInterval?: number }) =>
  useClientDataSWR(
    projectId ? projectReviewKeys.sites(projectId) : null,
    () => projectReviewService.listSites(projectId!),
    config,
  );

export const useProjectMembers = (projectId: string) =>
  useClientDataSWR(projectReviewKeys.members(projectId), () =>
    projectReviewService.listMembers(projectId),
  );

export const isForbidden = (error: unknown) =>
  error instanceof TRPCClientError && error.data?.code === 'FORBIDDEN';

/** The server refused to remove the creator: the project has to be transferred first. */
export const isCreatorTransferFirst = (error: unknown) =>
  error instanceof TRPCClientError && error.message === PROJECT_CREATOR_TRANSFER_FIRST;

/** The server refused to move a project that is, or still binds something, private. */
export const isPrivateTransfer = (error: unknown) =>
  error instanceof TRPCClientError && error.message === PROJECT_PRIVATE_TRANSFER;
