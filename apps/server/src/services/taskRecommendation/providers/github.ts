import { ConnectorDataError } from '@lobechat/connector-data';
import type {
  GitHubContribution,
  GitHubPullRequest,
  GitHubRepository,
  GitHubUserProfile,
} from '@lobechat/connector-data/github';
import { DEFAULT_ONBOARDING_TASK_RECOMMENDATION_PROMPT_CONFIG } from '@lobechat/prompts';
import type { CollectionError, OnboardingTaskSource } from '@lobechat/types';

import type { GitHubTaskRecommendationProviderConfig } from '../config';
import type { TaskRecommendationProvider } from '../types';

type GitHubSignal =
  | {
      kind: 'active_repository';
      relationship: 'owner';
      sourceUrl: string;
      value: GitHubRepository;
    }
  | {
      kind: 'profile_overview';
      relationship: 'owner';
      sourceUrl: string;
      value: GitHubUserProfile;
    }
  | {
      kind: 'recent_contribution';
      relationship: 'author' | 'participant' | 'reviewer';
      sourceUrl?: string;
      value: GitHubContribution;
    }
  | {
      kind: 'recent_pull_request';
      relationship: 'author';
      sourceUrl?: string;
      value: GitHubPullRequest;
    }
  | {
      kind: 'repository_maintenance';
      relationship: 'owner';
      sourceUrl: string;
      value: GitHubRepository;
    };

const PROFILE_FALLBACK_PRINCIPLES = [
  'No recent repositories, pull requests, or contribution records were returned by the connector scan. Return exactly one read-only onboarding task grounded in the supplied GitHub profile URL (for example, preparing a private technical watch brief or starter repository checklist tailored to the profile metadata) without claiming unverified repositories, issues, or pull requests exist.',
] as const;

/** Creates the independent GitHub task recommendation collector. */
export const createGitHubTaskRecommendationProvider = (
  config: GitHubTaskRecommendationProviderConfig = {
    ...DEFAULT_ONBOARDING_TASK_RECOMMENDATION_PROMPT_CONFIG.providers.github,
    maxContextLength: 24_000,
    maxSignals: 24,
    staleAfterDays: 120,
  },
): TaskRecommendationProvider => ({
  id: 'github',
  guide: { examples: config.examples, principles: config.principles },
  collect: async ({ connectorData }) => {
    const client = await connectorData.getGitHubClient();
    const [repositoryResult, pullRequestResult, contributionResult] = await Promise.allSettled([
      client.listRecentRepositories(),
      client.listRecentPullRequests(),
      client.listRecentContributions(),
    ]);
    const operations = [
      { key: 'repositories', result: repositoryResult },
      { key: 'pull_requests', result: pullRequestResult },
      { key: 'contributions', result: contributionResult },
    ] as const;
    const errors: CollectionError[] = operations.flatMap(({ key, result }) =>
      result.status === 'rejected'
        ? [
            {
              code: 'GITHUB_TASK_SIGNAL_COLLECTION_FAILED',
              message: 'GitHub task signal collection failed',
              operation: key,
              provider: 'github',
              retryable:
                result.reason instanceof ConnectorDataError ? result.reason.retryable : true,
            },
          ]
        : [],
    );

    const now = Date.now();
    const staleBefore = now - config.staleAfterDays * 24 * 60 * 60 * 1000;
    const repositories = repositoryResult.status === 'fulfilled' ? repositoryResult.value : [];
    const pullRequests = pullRequestResult.status === 'fulfilled' ? pullRequestResult.value : [];
    const contributions = contributionResult.status === 'fulfilled' ? contributionResult.value : [];
    const staleRepositories = repositories.filter(
      ({ pushedAt }) => pushedAt && new Date(pushedAt).getTime() < staleBefore,
    );
    const staleRepositoryNames = new Set(
      staleRepositories.map(({ nameWithOwner }) => nameWithOwner),
    );
    const activeRepositories = repositories.filter(
      ({ nameWithOwner }) => nameWithOwner && !staleRepositoryNames.has(nameWithOwner),
    );

    const activitySignals: GitHubSignal[] = [
      ...staleRepositories.map((value) => ({
        kind: 'repository_maintenance' as const,
        relationship: 'owner' as const,
        sourceUrl: `https://github.com/${value.nameWithOwner}`,
        value,
      })),

      ...pullRequests.map((value) => ({
        kind: 'recent_pull_request' as const,
        relationship: 'author' as const,
        sourceUrl:
          value.repository && value.number
            ? `https://github.com/${value.repository}/pull/${value.number}`
            : value.repository
              ? `https://github.com/${value.repository}`
              : undefined,
        value,
      })),

      ...contributions.map((value) => ({
        kind: 'recent_contribution' as const,
        relationship:
          value.type === 'pull_request_review'
            ? ('reviewer' as const)
            : value.type === 'pull_request'
              ? ('author' as const)
              : ('participant' as const),
        sourceUrl: value.repository ? `https://github.com/${value.repository}` : undefined,
        value,
      })),

      ...activeRepositories.map((value) => ({
        kind: 'active_repository' as const,
        relationship: 'owner' as const,
        sourceUrl: `https://github.com/${value.nameWithOwner}`,
        value,
      })),
    ].slice(0, config.maxSignals);

    let usedProfileFallback = false;
    const signals: GitHubSignal[] = [...activitySignals];
    let succeededOperations = operations.filter(
      ({ result }) => result.status === 'fulfilled',
    ).length;
    if (signals.length === 0 && succeededOperations > 0) {
      try {
        const profile = await client.getUserProfile();
        if (profile.login) {
          signals.push({
            kind: 'profile_overview',
            relationship: 'owner',
            sourceUrl: `https://github.com/${profile.login}`,
            value: profile,
          });
          usedProfileFallback = true;
          succeededOperations += 1;
        }
      } catch (error) {
        const retryable = error instanceof ConnectorDataError ? error.retryable : true;
        if (retryable) throw error;
        errors.push({
          code: 'GITHUB_TASK_SIGNAL_COLLECTION_FAILED',
          message: 'GitHub task signal collection failed',
          operation: 'profile',
          provider: 'github',
          retryable: false,
        });
      }
    }

    const context = JSON.stringify({ provider: 'github', signals }, null, 2).slice(
      0,
      config.maxContextLength,
    );
    const sources = [
      ...new Map(
        signals.flatMap((signal) =>
          'sourceUrl' in signal && signal.sourceUrl
            ? [
                [
                  signal.sourceUrl,
                  { type: 'github', url: signal.sourceUrl } satisfies OnboardingTaskSource,
                ] as const,
              ]
            : [],
        ),
      ).values(),
    ];

    return {
      context,
      diagnostics: {
        errors,
        evidenceCount: signals.length,
        failedCount: errors.length,
        succeededCount: succeededOperations,
      },
      ...(usedProfileFallback
        ? { promptPrinciples: PROFILE_FALLBACK_PRINCIPLES, recommendationLimit: 1 }
        : {}),
      signalCount: signals.length,
      sources,
    };
  },
});
