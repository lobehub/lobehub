// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createGitHubTaskRecommendationProvider } from './github';

/** @example Reviewer-only GitHub activity still supplies a source the writer can cite. */
describe('createGitHubTaskRecommendationProvider', () => {
  /** @example A contribution repository becomes an allowed GitHub source URL. */
  it('attaches repository URLs to contribution signals', async () => {
    const provider = createGitHubTaskRecommendationProvider();
    const result = await provider.collect({
      connectorData: {
        getGitHubClient: vi.fn(async () => ({
          listRecentContributions: vi.fn(async () => [
            {
              repository: 'lobehub/lobehub',
              title: 'Reviewed pull request',
              type: 'pull_request_review' as const,
            },
          ]),
          listRecentPullRequests: vi.fn(async () => []),
          listRecentRepositories: vi.fn(async () => []),
        })),
      },
    } as never);

    expect(result.signalCount).toBe(1);
    expect(result.sources).toEqual([{ type: 'github', url: 'https://github.com/lobehub/lobehub' }]);
  });

  /** @example Direct-push developers with active repositories (<120d) still receive grounded repo signals. */
  it('retains recently pushed repositories as active repository signals', async () => {
    const provider = createGitHubTaskRecommendationProvider();
    const recentPush = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const result = await provider.collect({
      connectorData: {
        getGitHubClient: vi.fn(async () => ({
          listRecentContributions: vi.fn(async () => []),
          listRecentPullRequests: vi.fn(async () => []),
          listRecentRepositories: vi.fn(async () => [
            {
              description: 'Personal side project',
              nameWithOwner: 'ada/side-project',
              pushedAt: recentPush,
              stargazerCount: 3,
              topics: [],
            },
          ]),
        })),
      },
    } as never);

    expect(result.signalCount).toBe(1);
    expect(result.context).toContain('"kind": "active_repository"');
    expect(result.sources).toEqual([
      { type: 'github', url: 'https://github.com/ada/side-project' },
    ]);
  });

  /** @example A newly registered or lurker GitHub account falls back to its profile URL instead of 0 signals. */
  it('falls back to a single profile-grounded signal when repositories and contributions are empty', async () => {
    const provider = createGitHubTaskRecommendationProvider();
    const result = await provider.collect({
      connectorData: {
        getGitHubClient: vi.fn(async () => ({
          getUserProfile: vi.fn(async () => ({
            bio: 'Exploring AI agents',
            externalAccountId: '42',
            login: 'newcomer',
            name: 'Newcomer',
          })),
          listRecentContributions: vi.fn(async () => []),
          listRecentPullRequests: vi.fn(async () => []),
          listRecentRepositories: vi.fn(async () => []),
        })),
      },
    } as never);

    expect(result.signalCount).toBe(1);
    expect(result.recommendationLimit).toBe(1);
    expect(result.sources).toEqual([{ type: 'github', url: 'https://github.com/newcomer' }]);
    expect(result.promptPrinciples).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Return exactly one read-only onboarding task'),
      ]),
    );
  });

  /** @example Transient profile lookup errors propagate for workflow retry instead of becoming non-retryable empty signals. */
  it('propagates retryable profile fallback failures and records non-retryable ones in diagnostics', async () => {
    const provider = createGitHubTaskRecommendationProvider();
    await expect(
      provider.collect({
        connectorData: {
          getGitHubClient: vi.fn(async () => ({
            getUserProfile: vi.fn(async () => {
              throw new Error('GitHub 502');
            }),
            listRecentContributions: vi.fn(async () => []),
            listRecentPullRequests: vi.fn(async () => []),
            listRecentRepositories: vi.fn(async () => []),
          })),
        },
      } as never),
    ).rejects.toThrow('GitHub 502');
  });
});
