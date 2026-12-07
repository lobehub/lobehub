import { ConnectorDataError } from '@lobechat/connector-data';
import type { TwitterPost, TwitterProfile } from '@lobechat/connector-data/twitter';
import { DEFAULT_ONBOARDING_TASK_RECOMMENDATION_PROMPT_CONFIG } from '@lobechat/prompts';
import type { OnboardingTaskSource } from '@lobechat/types';

import type { TwitterTaskRecommendationProviderConfig } from '../config';
import type { TaskRecommendationProvider } from '../types';

interface TwitterPostSignal {
  kind: 'authored_post' | 'mention';
  post: TwitterPost;
}

type TwitterSignal =
  | TwitterPostSignal
  | {
      kind: 'profile_overview';
      profile: Pick<TwitterProfile, 'description' | 'name' | 'sourceUrl' | 'username'>;
    };

const PROFILE_FALLBACK_PRINCIPLES = [
  'No authored posts or public mentions were returned in the bounded 7-day search window. Return exactly one read-only onboarding task grounded in the supplied profile URL (for example, preparing a private content topic brief or industry watch checklist tailored to the profile bio and display name) without claiming unverified recent posts or performing any X action.',
] as const;

/**
 * Creates the independent X task recommendation collector.
 *
 * Use when:
 * - The onboarding task workflow needs recent public post and mention signals
 * - Tests or product tuning need to inject a bounded X collection policy
 *
 * Expects:
 * - A read-only X connector available through Connector Data
 * - Prompt guidance that keeps all social side effects behind later user approval
 *
 * Returns:
 * - A registry-ready provider that emits grounded public post URLs and bounded evidence
 */
export const createTwitterTaskRecommendationProvider = (
  config: TwitterTaskRecommendationProviderConfig = {
    ...DEFAULT_ONBOARDING_TASK_RECOMMENDATION_PROMPT_CONFIG.providers.twitter,
    maxContextLength: 24_000,
    maxSignals: 32,
  },
): TaskRecommendationProvider => ({
  id: 'twitter',
  guide: { examples: config.examples, principles: config.principles },
  collect: async ({ connectorData }) => {
    const client = await connectorData.getTwitterClient();
    const profile = await client.getProfile();
    const searches = [
      {
        kind: 'authored_post',
        query: `from:${profile.username} -is:retweet`,
      },
      {
        kind: 'mention',
        query: `@${profile.username} -from:${profile.username} -is:retweet`,
      },
    ] as const;
    const maxResults = Math.max(10, Math.ceil(config.maxSignals / searches.length));
    const settled = await Promise.allSettled(
      searches.map(({ query }) => client.searchRecentPosts({ maxResults, query })),
    );
    const errors = settled.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            {
              code: 'TWITTER_TASK_SIGNAL_COLLECTION_FAILED',
              message: 'X task signal collection failed',
              operation: searches[index].kind,
              provider: 'twitter',
              retryable:
                result.reason instanceof ConnectorDataError ? result.reason.retryable : true,
            },
          ]
        : [],
    );
    const candidates = settled.flatMap((result, index): TwitterPostSignal[] =>
      result.status === 'fulfilled'
        ? result.value.map((post) => ({ kind: searches[index].kind, post }))
        : [],
    );
    const postSignals = [
      ...new Map(candidates.map((signal) => [signal.post.id, signal])).values(),
    ].slice(0, config.maxSignals);
    const hasFulfilledSearch = settled.some(({ status }) => status === 'fulfilled');
    const usedProfileFallback =
      postSignals.length === 0 && hasFulfilledSearch && Boolean(profile.sourceUrl);
    const profileSnapshot = {
      description: profile.description,
      name: profile.name,
      sourceUrl: profile.sourceUrl,
      username: profile.username,
    };
    const signals: TwitterSignal[] = usedProfileFallback
      ? [{ kind: 'profile_overview', profile: profileSnapshot }]
      : postSignals;
    const sources: OnboardingTaskSource[] = usedProfileFallback
      ? [
          {
            title: `@${profile.username}`.slice(0, 160),
            type: 'twitter',
            url: profile.sourceUrl,
          },
        ]
      : [
          ...new Map(
            postSignals.map(({ post }) => [
              post.sourceUrl,
              {
                title: post.text.replaceAll(/\s+/g, ' ').slice(0, 160),
                type: 'twitter',
                url: post.sourceUrl,
              } satisfies OnboardingTaskSource,
            ]),
          ).values(),
        ];

    return {
      context: JSON.stringify(
        {
          profile: profileSnapshot,
          provider: 'twitter',
          recentSearchWindowDays: 7,
          signals,
        },
        null,
        2,
      ).slice(0, config.maxContextLength),
      diagnostics: {
        errors,
        evidenceCount: signals.length,
        failedCount: errors.length,
        succeededCount: 1 + settled.filter(({ status }) => status === 'fulfilled').length,
      },
      ...(usedProfileFallback
        ? { promptPrinciples: PROFILE_FALLBACK_PRINCIPLES, recommendationLimit: 1 }
        : {}),
      signalCount: signals.length,
      sources,
    };
  },
});
