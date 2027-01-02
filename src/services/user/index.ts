import type {
  ConfirmOnboardingUnderstandingInput,
  FavoriteModel,
  HeteroPermissionMode,
  HeteroPermissionModeDir,
  OnboardingUnderstandingPollingResult,
  PersonalSystemAgentKey,
  RetryOnboardingUnderstandingProviderInput,
  ReviseOnboardingUnderstandingInput,
  StartOnboardingUnderstandingInput,
} from '@lobechat/types';
import { type PartialDeep } from 'type-fest';

import { takeSpaBootstrap } from '@/libs/spaBootstrap';
import { lambdaClient } from '@/libs/trpc/client';
import {
  type SSOProvider,
  type UserGuide,
  type UserInitializationState,
  type UserOnboarding,
  type UserPasskeys,
  type UserPreference,
} from '@/types/user';
import { type UserSettings } from '@/types/user/settings';

export class UserService {
  confirmOnboardingUnderstanding = async (input: ConfirmOnboardingUnderstandingInput) => {
    return lambdaClient.user.confirmOnboardingUnderstanding.mutate(input);
  };

  getOnboardingUnderstanding = async (
    topicId: string,
  ): Promise<OnboardingUnderstandingPollingResult> => {
    return lambdaClient.user.getOnboardingUnderstanding.query({ topicId });
  };

  getUserActivitySummary = async (): Promise<{
    lastUserMessageAt: Date | null;
    userCreatedAt: Date | null;
  }> => {
    return lambdaClient.user.getUserActivitySummary.query();
  };

  getUserRegistrationDuration = async (): Promise<{
    createdAt: string;
    duration: number;
    updatedAt: string;
  }> => {
    return lambdaClient.user.getUserRegistrationDuration.query();
  };

  #userStateRequest?: { promise: Promise<UserInitializationState>; scope: string };

  /**
   * Concurrent callers that pass the same cache scope (identity and workspace)
   * share one request: the user bootstrap sync and the builtin-tool replica both
   * read it when the app mounts. The request carries the workspace header, and
   * an account switch must not receive the previous identity's answer, so a
   * different scope, or none, sends its own. The first call of the page answers
   * from the server-rendered bootstrap when there is one.
   */
  getUserState = async (scope?: string): Promise<UserInitializationState> => {
    const inFlight = this.#userStateRequest;
    if (scope !== undefined && inFlight?.scope === scope) return inFlight.promise;

    const bootstrap = takeSpaBootstrap('userState');
    const promise = (
      bootstrap ? Promise.resolve(bootstrap) : lambdaClient.user.getUserState.query()
    ).finally(() => {
      if (this.#userStateRequest?.promise === promise) this.#userStateRequest = undefined;
    });
    if (scope !== undefined) this.#userStateRequest = { promise, scope };

    return promise;
  };

  getPasskeys = async (): Promise<UserPasskeys> => {
    return lambdaClient.user.getPasskeys.query();
  };

  getUserSSOProviders = async (): Promise<SSOProvider[]> => {
    return lambdaClient.user.getUserSSOProviders.query();
  };

  finishOnboarding = async () => {
    return lambdaClient.user.finishOnboarding.mutate({});
  };

  retryOnboardingUnderstandingSource = async (
    input: RetryOnboardingUnderstandingProviderInput,
  ): Promise<OnboardingUnderstandingPollingResult> => {
    return lambdaClient.user.retryOnboardingUnderstandingSource.mutate(input);
  };

  reviseOnboardingUnderstanding = async (
    input: ReviseOnboardingUnderstandingInput,
  ): Promise<OnboardingUnderstandingPollingResult> => {
    return lambdaClient.user.reviseOnboardingUnderstanding.mutate(input);
  };

  startOnboardingUnderstanding = async (
    input: StartOnboardingUnderstandingInput,
  ): Promise<OnboardingUnderstandingPollingResult> => {
    return lambdaClient.user.startOnboardingUnderstanding.mutate(input);
  };

  updateOnboarding = async (onboarding: UserOnboarding) => {
    return lambdaClient.user.updateOnboarding.mutate(onboarding);
  };

  updateAvatar = async (avatar: string) => {
    return lambdaClient.user.updateAvatar.mutate(avatar);
  };

  updateBio = async (bio: string) => {
    return lambdaClient.user.updateBio.mutate(bio);
  };

  updateInterests = async (interests: string[]) => {
    return lambdaClient.user.updateInterests.mutate(interests);
  };

  listSessions = async () => {
    return lambdaClient.user.listSessions.query();
  };

  revokeSession = async (id: string) => {
    return lambdaClient.user.revokeSession.mutate({ id });
  };

  signOutAllDevices = async () => {
    return lambdaClient.user.signOutAllDevices.mutate();
  };

  updateFullName = async (fullName: string) => {
    return lambdaClient.user.updateFullName.mutate(fullName);
  };

  updateUsername = async (username: string) => {
    return lambdaClient.user.updateUsername.mutate(username);
  };

  /** Wave goal asks off the approval island for every client of this account. */
  addIslandDismissals = async (keys: string[]): Promise<string[]> => {
    return lambdaClient.user.addIslandDismissals.mutate({ keys });
  };

  updatePreference = async (preference: Partial<UserPreference>) => {
    return lambdaClient.user.updatePreference.mutate(preference);
  };

  /** Star or unstar a model of the model switch panel; resolves to the stored list. */
  setFavoriteModel = async (item: FavoriteModel, favorite: boolean): Promise<FavoriteModel[]> =>
    lambdaClient.user.setFavoriteModel.mutate({ ...item, favorite });

  /** Personal-mode "New worktree" switch for one directory; resolves to the stored list. */
  setWorktreeModeDir = async (key: string, enabled: boolean): Promise<string[]> => {
    return lambdaClient.user.setWorktreeModeDir.mutate({ enabled, key });
  };

  /** Personal-mode Codex Plan switch for one directory; resolves to the stored list. */
  setHeteroPlanModeDir = async (key: string, enabled: boolean): Promise<string[]> =>
    lambdaClient.user.setHeteroPlanModeDir.mutate({ enabled, key });

  /** Personal-mode Claude Code permission mode for one directory; resolves to the stored list. */
  setHeteroPermissionModeDir = async (
    key: string,
    mode: HeteroPermissionMode,
  ): Promise<HeteroPermissionModeDir[]> =>
    lambdaClient.user.setHeteroPermissionModeDir.mutate({ key, mode });

  updateGuide = async (guide: Partial<UserGuide>) => {
    return lambdaClient.user.updateGuide.mutate(guide);
  };

  updateToolIntervention = async (value: {
    appendAllowList?: string[];
    approvalMode?: 'auto-run' | 'allow-list' | 'manual';
  }) => {
    return lambdaClient.user.updateToolIntervention.mutate(value);
  };

  updatePersonalSystemAgent = async (
    key: PersonalSystemAgentKey,
    value: { enabled?: boolean; model?: string; provider?: string },
  ) => {
    return lambdaClient.user.updatePersonalSystemAgent.mutate({ key, value });
  };

  updateToolChannels = async (value: { crawlerImpls?: string[]; searchProviders?: string[] }) => {
    return lambdaClient.user.updateToolChannels.mutate(value);
  };

  updateUninstalledBuiltinTools = async (
    uninstalledBuiltinTools: string[],
    workspaceId: string | null,
  ) => {
    return lambdaClient.user.updateUninstalledBuiltinTools.mutate({
      uninstalledBuiltinTools,
      workspaceId,
    });
  };

  updateUserSettings = async (value: PartialDeep<UserSettings>, signal?: AbortSignal) => {
    return lambdaClient.user.updateSettings.mutate(value, { signal });
  };

  resetUserSettings = async () => {
    return lambdaClient.user.resetSettings.mutate();
  };
}

export const userService = new UserService();
