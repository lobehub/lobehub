import { describe, expect, it, vi } from 'vitest';

import type { SPABootstrap } from '@/types/spaServerConfig';
import { testService } from '~test-utils';

import { UserService, userService } from './index';

const mockLambdaClient = vi.hoisted(() => ({
  user: {
    confirmOnboardingUnderstanding: { mutate: vi.fn() },
    getOnboardingUnderstanding: { query: vi.fn() },
    getUserRegistrationDuration: { query: vi.fn() },
    getUserState: { query: vi.fn() },
    getUserSSOProviders: { query: vi.fn() },
    retryOnboardingUnderstandingSource: { mutate: vi.fn() },
    reviseOnboardingUnderstanding: { mutate: vi.fn() },
    startOnboardingUnderstanding: { mutate: vi.fn() },
    updateAvatar: { mutate: vi.fn() },
    updateBio: { mutate: vi.fn() },
    updateFullName: { mutate: vi.fn() },
    updatePreference: { mutate: vi.fn() },
    updateGuide: { mutate: vi.fn() },
    updateSettings: { mutate: vi.fn() },
    resetSettings: { mutate: vi.fn() },
  },
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: mockLambdaClient,
}));

describe('UserService', () => {
  testService(UserService);

  describe('getUserRegistrationDuration', () => {
    it('should call lambdaClient.user.getUserRegistrationDuration.query', async () => {
      const mockResult = { createdAt: '2024-01-01', duration: 100, updatedAt: '2024-01-02' };
      mockLambdaClient.user.getUserRegistrationDuration.query.mockResolvedValueOnce(mockResult);

      const result = await userService.getUserRegistrationDuration();

      expect(mockLambdaClient.user.getUserRegistrationDuration.query).toHaveBeenCalled();
      expect(result).toEqual(mockResult);
    });
  });

  /**
   * @example
   * expect(result.id).toBe('session-1');
   */
  it('exposes the onboarding Understanding lifecycle', async () => {
    const pollingResult = { id: 'session-1', sources: {}, status: 'pending' };
    mockLambdaClient.user.startOnboardingUnderstanding.mutate.mockResolvedValueOnce(pollingResult);
    mockLambdaClient.user.getOnboardingUnderstanding.query.mockResolvedValueOnce(pollingResult);
    mockLambdaClient.user.reviseOnboardingUnderstanding.mutate.mockResolvedValueOnce(pollingResult);
    mockLambdaClient.user.retryOnboardingUnderstandingSource.mutate.mockResolvedValueOnce(
      pollingResult,
    );
    mockLambdaClient.user.confirmOnboardingUnderstanding.mutate.mockResolvedValueOnce({
      confirmed: true,
    });

    await userService.startOnboardingUnderstanding({
      providerIds: ['github'],
      responseLanguage: 'en-US',
      topicId: 'topic-1',
    });
    await userService.getOnboardingUnderstanding('topic-1');
    await userService.reviseOnboardingUnderstanding({
      expectedFeedbackRevision: 0,
      feedback: 'Focus on infrastructure.',
      providerIds: ['gmail'],
      responseLanguage: 'en-US',
      sessionId: 'session-1',
      topicId: 'topic-1',
    });
    await userService.retryOnboardingUnderstandingSource({
      providerId: 'gmail',
      responseLanguage: 'en-US',
      sessionId: 'session-1',
      topicId: 'topic-1',
    });
    await userService.confirmOnboardingUnderstanding({
      resultId: 'result-1',
      sessionId: 'session-1',
      topicId: 'topic-1',
    });

    expect(mockLambdaClient.user.startOnboardingUnderstanding.mutate).toHaveBeenCalledWith({
      providerIds: ['github'],
      responseLanguage: 'en-US',
      topicId: 'topic-1',
    });
    expect(mockLambdaClient.user.getOnboardingUnderstanding.query).toHaveBeenCalledWith({
      topicId: 'topic-1',
    });
    expect(mockLambdaClient.user.reviseOnboardingUnderstanding.mutate).toHaveBeenCalledWith({
      expectedFeedbackRevision: 0,
      feedback: 'Focus on infrastructure.',
      providerIds: ['gmail'],
      responseLanguage: 'en-US',
      sessionId: 'session-1',
      topicId: 'topic-1',
    });
    expect(mockLambdaClient.user.retryOnboardingUnderstandingSource.mutate).toHaveBeenCalled();
    expect(mockLambdaClient.user.confirmOnboardingUnderstanding.mutate).toHaveBeenCalled();
  });

  describe('getUserState', () => {
    it('should call lambdaClient.user.getUserState.query', async () => {
      const mockState = { isOnboarded: true, preference: {}, settings: {} };
      mockLambdaClient.user.getUserState.query.mockResolvedValueOnce(mockState);

      const result = await userService.getUserState();

      expect(mockLambdaClient.user.getUserState.query).toHaveBeenCalled();
      expect(result).toEqual(mockState);
    });

    it('shares one request between concurrent callers', async () => {
      const query = mockLambdaClient.user.getUserState.query;
      query.mockClear();
      const mockState = { preference: {}, settings: {} };
      const { promise, resolve } = Promise.withResolvers<typeof mockState>();
      query.mockReturnValueOnce(promise);

      const first = userService.getUserState('user-1:personal');
      const second = userService.getUserState('user-1:personal');
      resolve(mockState);

      await expect(Promise.all([first, second])).resolves.toEqual([mockState, mockState]);
      expect(query).toHaveBeenCalledTimes(1);

      // Once settled, the next read goes back to the server.
      query.mockResolvedValueOnce(mockState);
      await userService.getUserState('user-1:personal');
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('does not hand an in-flight request to another identity', async () => {
      const query = mockLambdaClient.user.getUserState.query;
      query.mockClear();
      const previous = Promise.withResolvers<{ userId: string }>();
      query.mockReturnValueOnce(previous.promise);
      query.mockResolvedValueOnce({ userId: 'user-2' });

      const first = userService.getUserState('user-1:personal');
      const second = userService.getUserState('user-2:personal');
      previous.resolve({ userId: 'user-1' });

      await expect(first).resolves.toEqual({ userId: 'user-1' });
      await expect(second).resolves.toEqual({ userId: 'user-2' });
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('answers the first call from the server-rendered bootstrap', async () => {
      const bootState = {
        preference: {},
        settings: {},
        userId: 'user-1',
      } as SPABootstrap['userState'];
      window.__SPA_BOOTSTRAP__ = {
        globalConfig: {} as SPABootstrap['globalConfig'],
        userState: bootState,
      };
      // The page bootstrap is read once per module instance: load a fresh one after setting it.
      vi.resetModules();
      const { userService: freshService } = await import('./index');
      const query = mockLambdaClient.user.getUserState.query;
      query.mockClear();

      await expect(freshService.getUserState()).resolves.toBe(bootState);
      expect(query).not.toHaveBeenCalled();

      query.mockResolvedValueOnce({ preference: {}, settings: {} });
      await freshService.getUserState();
      expect(query).toHaveBeenCalledTimes(1);

      delete window.__SPA_BOOTSTRAP__;
    });
  });

  describe('getUserSSOProviders', () => {
    it('should call lambdaClient.user.getUserSSOProviders.query', async () => {
      const mockProviders = [
        { provider: 'github', email: 'test@example.com', providerAccountId: '123' },
      ];
      mockLambdaClient.user.getUserSSOProviders.query.mockResolvedValueOnce(mockProviders);

      const result = await userService.getUserSSOProviders();

      expect(mockLambdaClient.user.getUserSSOProviders.query).toHaveBeenCalled();
      expect(result).toEqual(mockProviders);
    });
  });

  describe('updateAvatar', () => {
    it('should call lambdaClient.user.updateAvatar.mutate with avatar string', async () => {
      mockLambdaClient.user.updateAvatar.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateAvatar('https://example.com/avatar.png');

      expect(mockLambdaClient.user.updateAvatar.mutate).toHaveBeenCalledWith(
        'https://example.com/avatar.png',
      );
    });
  });

  describe('updateFullName', () => {
    it('should call lambdaClient.user.updateFullName.mutate with fullName string', async () => {
      mockLambdaClient.user.updateFullName.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateFullName('John Doe');

      expect(mockLambdaClient.user.updateFullName.mutate).toHaveBeenCalledWith('John Doe');
    });
  });

  describe('updateBio', () => {
    it('should call lambdaClient.user.updateBio.mutate with bio string', async () => {
      mockLambdaClient.user.updateBio.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateBio('Building AI agents');

      expect(mockLambdaClient.user.updateBio.mutate).toHaveBeenCalledWith('Building AI agents');
    });
  });

  describe('updatePreference', () => {
    it('should call lambdaClient.user.updatePreference.mutate with preference object', async () => {
      const preference = { hideSyncAlert: true };
      mockLambdaClient.user.updatePreference.mutate.mockResolvedValueOnce({ success: true });

      await userService.updatePreference(preference);

      expect(mockLambdaClient.user.updatePreference.mutate).toHaveBeenCalledWith(preference);
    });
  });

  describe('updateGuide', () => {
    it('should call lambdaClient.user.updateGuide.mutate with guide object', async () => {
      const guide = { moveSettingsToAvatar: true };
      mockLambdaClient.user.updateGuide.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateGuide(guide);

      expect(mockLambdaClient.user.updateGuide.mutate).toHaveBeenCalledWith(guide);
    });
  });

  describe('updateUserSettings', () => {
    it('should call lambdaClient.user.updateSettings.mutate with settings', async () => {
      const settings = { general: { fontSize: 14 } };
      mockLambdaClient.user.updateSettings.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateUserSettings(settings);

      expect(mockLambdaClient.user.updateSettings.mutate).toHaveBeenCalledWith(settings, {
        signal: undefined,
      });
    });

    it('should pass abort signal when provided', async () => {
      const settings = { general: { fontSize: 16 } };
      const abortController = new AbortController();
      mockLambdaClient.user.updateSettings.mutate.mockResolvedValueOnce({ success: true });

      await userService.updateUserSettings(settings, abortController.signal);

      expect(mockLambdaClient.user.updateSettings.mutate).toHaveBeenCalledWith(settings, {
        signal: abortController.signal,
      });
    });
  });

  describe('resetUserSettings', () => {
    it('should call lambdaClient.user.resetSettings.mutate', async () => {
      mockLambdaClient.user.resetSettings.mutate.mockResolvedValueOnce({ success: true });

      await userService.resetUserSettings();

      expect(mockLambdaClient.user.resetSettings.mutate).toHaveBeenCalled();
    });
  });
});
