import type { ProjectMemberRole } from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

export type ProjectSiteList = Awaited<
  ReturnType<typeof lambdaClient.projectReview.listSites.query>
>;
export type ProjectSiteItem = ProjectSiteList[number];
export type ProjectMemberList = Awaited<
  ReturnType<typeof lambdaClient.projectReview.listMembers.query>
>;
export type ProjectMemberItem = ProjectMemberList['members'][number];

export interface ProjectSiteInput {
  name: string;
  origins: string[];
}

class ProjectReviewService {
  createSite = (projectId: string, input: ProjectSiteInput) =>
    lambdaClient.projectReview.createSite.mutate({ projectId, ...input });

  deleteSite = (id: string) => lambdaClient.projectReview.deleteSite.mutate({ id });

  listMembers = (projectId: string) => lambdaClient.projectReview.listMembers.query({ projectId });

  listTransferCandidates = (projectId: string) =>
    lambdaClient.projectReview.listTransferCandidates.query({ projectId });

  listSites = (projectId: string) => lambdaClient.projectReview.listSites.query({ projectId });

  removeMember = (projectId: string, userId: string) =>
    lambdaClient.projectReview.removeMember.mutate({ projectId, userId });

  setMemberRole = (projectId: string, userId: string, role: ProjectMemberRole | null) =>
    lambdaClient.projectReview.setMemberRole.mutate({ projectId, userId, role });

  transferProject = (projectId: string, userId: string) =>
    lambdaClient.projectReview.transferProject.mutate({ projectId, userId });

  updateSite = (id: string, input: Partial<ProjectSiteInput>) =>
    lambdaClient.projectReview.updateSite.mutate({ id, ...input });
}

export const projectReviewService = new ProjectReviewService();
