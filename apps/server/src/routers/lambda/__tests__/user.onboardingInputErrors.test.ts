// @vitest-environment node
import { MAX_UNDERSTANDING_FEEDBACK_LENGTH } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { userRouter } from '../user';

const mockUnderstandingService = vi.hoisted(() => ({ revise: vi.fn() }));
const mockTaskRecommendationService = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@lobechat/database', () => {
  class StaleUnderstandingSessionError extends Error {}
  class StaleUnderstandingRevisionError extends Error {}
  class UnderstandingPreconditionError extends Error {}
  class UnderstandingResourceNotFoundError extends Error {}
  class UnderstandingSessionNotFoundError extends Error {}

  return {
    StaleUnderstandingRevisionError,
    StaleUnderstandingSessionError,
    UnderstandingPreconditionError,
    UnderstandingResourceNotFoundError,
    UnderstandingSessionNotFoundError,
  };
});

vi.mock('@/business/server/user', () => ({
  getReferralStatus: vi.fn(),
  getSubscriptionPlan: vi.fn(),
  onUserActivityForBusiness: vi.fn(),
}));

vi.mock('@/database/server', () => ({ serverDB: {} }));
vi.mock('@/database/models/message');
vi.mock('@/database/models/rbac');
vi.mock('@/database/models/session');
vi.mock('@/database/models/user');
vi.mock('@/server/modules/KeyVaultsEncrypt');
vi.mock('@/server/modules/S3');
vi.mock('@/server/services/user');
vi.mock('@/server/services/understanding/service', () => ({
  createUnderstandingService: vi.fn(async () => mockUnderstandingService),
}));
vi.mock('@/server/services/taskRecommendation/service', () => {
  class StaleTaskRecommendationSessionError extends Error {}
  class TaskRecommendationNotFoundError extends Error {}

  return {
    createTaskRecommendationService: vi.fn(async () => mockTaskRecommendationService),
    StaleTaskRecommendationSessionError,
    TaskRecommendationNotFoundError,
  };
});
vi.mock('@/server/workflows/onboardingUnderstanding', () => {
  class UnderstandingWorkflowUnavailableError extends Error {}

  return { UnderstandingWorkflowUnavailableError };
});

/**
 * Onboarding middlewares unwrap tRPC's error to recover domain errors. Input validation
 * failures must not take that path: they are client errors and stay `BAD_REQUEST`.
 */
describe('userRouter onboarding input validation errors', () => {
  const caller = userRouter.createCaller({ userId: 'test-user-id' });
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('keeps an over-long understanding feedback as BAD_REQUEST', async () => {
    await expect(
      caller.reviseOnboardingUnderstanding({
        feedback: 'a'.repeat(MAX_UNDERSTANDING_FEEDBACK_LENGTH + 1),
        providerIds: ['gmail'],
        responseLanguage: 'en-US',
        sessionId: 'session-1',
        topicId: 'topic-1',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(mockUnderstandingService.revise).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalledWith(
      '[user:onboardingUnderstanding]',
      expect.anything(),
    );
  });

  it('keeps an invalid task recommendation input as BAD_REQUEST', async () => {
    await expect(
      caller.getOnboardingTaskRecommendations({ topicId: 'a'.repeat(513) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(mockTaskRecommendationService.get).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalledWith(
      '[user:onboardingTaskRecommendations]',
      expect.anything(),
    );
  });
});
