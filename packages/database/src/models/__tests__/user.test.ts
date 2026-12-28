import type { UserPreference } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agents,
  chatGroups,
  goalNodeDecisions,
  goalNodes,
  goals,
  messages,
  nextauthAccounts,
  sessions,
  topics,
  users,
  userSettings,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AGENT_TRANSFER_PENDING_OWNER_DELETE, AgentTransferJobModel } from '../agentTransferJob';
import type { ListUsersForMemoryExtractorCursor } from '../user';
import { UserModel, UserNotFoundError } from '../user';

const userId = 'user-model-test';
const otherUserId = 'other-user-test';

const serverDB: LobeChatDatabase = await getTestDB();
const userModel = new UserModel(serverDB, userId);

// Mock decryptor function
const mockDecryptor = vi.fn().mockResolvedValue({});

describe('UserModel', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values([
      { id: userId, email: 'test@example.com', fullName: 'Test User' },
      { id: otherUserId, email: 'other@example.com' },
    ]);
  });

  afterEach(async () => {
    await serverDB.delete(users);
    vi.clearAllMocks();
  });

  describe('getUserActivitySummary', () => {
    it('returns the user creation time and latest user-authored message', async () => {
      const userCreatedAt = new Date('2026-01-01T00:00:00.000Z');
      const latestUserMessageAt = new Date('2026-03-01T00:00:00.000Z');
      await serverDB.update(users).set({ createdAt: userCreatedAt }).where(eq(users.id, userId));
      await serverDB.insert(messages).values([
        {
          content: 'older',
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
          id: 'activity-user-old',
          role: 'user',
          userId,
        },
        {
          content: 'ignored assistant',
          createdAt: new Date('2026-04-01T00:00:00.000Z'),
          id: 'activity-assistant',
          role: 'assistant',
          userId,
        },
        {
          content: 'latest',
          createdAt: latestUserMessageAt,
          id: 'activity-user-latest',
          role: 'user',
          userId,
        },
        {
          content: 'other user',
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          id: 'activity-other-user',
          role: 'user',
          userId: otherUserId,
        },
      ]);

      await expect(userModel.getUserActivitySummary()).resolves.toEqual({
        lastUserMessageAt: latestUserMessageAt,
        userCreatedAt,
      });
    });

    it('returns a null message time when the user has never sent a message', async () => {
      const result = await userModel.getUserActivitySummary();

      expect(result.lastUserMessageAt).toBeNull();
      expect(result.userCreatedAt).toBeInstanceOf(Date);
    });

    /**
     * ROOT CAUSE: the newest message was found by reading every message the user ever wrote, on
     * each home page load. Heavy accounts waited seconds for it.
     */
    it('finds a recent message through the newest topics without reading every message', async () => {
      const writtenAt = new Date(Date.now() - 60 * 60_000);
      await serverDB.insert(topics).values({ id: 'activity-topic', userId });
      await serverDB.insert(messages).values([
        {
          content: 'earlier',
          createdAt: new Date(writtenAt.getTime() - 60_000),
          id: 'activity-topic-earlier',
          role: 'user',
          topicId: 'activity-topic',
          userId,
        },
        {
          content: 'latest',
          createdAt: writtenAt,
          id: 'activity-topic-latest',
          role: 'user',
          topicId: 'activity-topic',
          userId,
        },
      ]);
      const queries = vi.spyOn(serverDB, 'select');

      const result = await userModel.getUserActivitySummary();

      expect(result.lastUserMessageAt).toEqual(writtenAt);
      expect(result.userCreatedAt).toBeInstanceOf(Date);
      // Only the lookup through topics ran: its two subqueries and the query around them.
      expect(queries).toHaveBeenCalledTimes(3);
      queries.mockRestore();
    });

    it('reads every message when the newest topics hold no recent one', async () => {
      const lastAt = new Date(Date.now() - 45 * 24 * 60 * 60_000);
      await serverDB.insert(topics).values({ id: 'activity-topic', userId });
      await serverDB.insert(messages).values({
        content: 'long ago',
        createdAt: lastAt,
        id: 'activity-long-ago',
        role: 'user',
        topicId: 'activity-topic',
        userId,
      });

      await expect(userModel.getUserActivitySummary()).resolves.toMatchObject({
        lastUserMessageAt: lastAt,
      });
    });

    it('does not take a recent message beneath a trashed topic for activity', async () => {
      await serverDB.insert(topics).values({
        deletedAt: new Date(),
        id: 'activity-trashed-topic',
        isDeleted: true,
        userId,
      });
      await serverDB.insert(messages).values({
        content: 'hidden',
        createdAt: new Date(),
        id: 'activity-hidden-recent',
        role: 'user',
        topicId: 'activity-trashed-topic',
        userId,
      });

      const result = await userModel.getUserActivitySummary();
      expect(result.lastUserMessageAt).toBeNull();
    });

    it('ignores newer messages beneath a trashed topic', async () => {
      const visibleMessageAt = new Date('2026-03-01T00:00:00.000Z');
      await serverDB.insert(topics).values({
        deletedAt: new Date('2026-04-01T00:00:00.000Z'),
        id: 'activity-trashed-topic',
        isDeleted: true,
        title: 'Trashed topic',
        userId,
      });
      await serverDB.insert(messages).values([
        {
          content: 'visible topic-less activity',
          createdAt: visibleMessageAt,
          id: 'activity-visible-topicless',
          role: 'user',
          userId,
        },
        {
          content: 'hidden child activity',
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          id: 'activity-hidden-child',
          role: 'user',
          topicId: 'activity-trashed-topic',
          userId,
        },
      ]);

      await expect(userModel.getUserActivitySummary()).resolves.toMatchObject({
        lastUserMessageAt: visibleMessageAt,
      });
    });
  });

  describe('getUserRegistrationDuration', () => {
    it('should return registration duration for existing user', async () => {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      await serverDB.update(users).set({ createdAt: thirtyDaysAgo }).where(eq(users.id, userId));

      const result = await userModel.getUserRegistrationDuration();

      expect(result.duration).toBeGreaterThanOrEqual(30);
      expect(result.createdAt).toBeDefined();
      expect(result.updatedAt).toBeDefined();
    });

    it('should return default duration for non-existent user', async () => {
      const nonExistentUserModel = new UserModel(serverDB, 'non-existent');

      const result = await nonExistentUserModel.getUserRegistrationDuration();

      expect(result.duration).toBe(1);
    });
  });

  describe('getUserState', () => {
    it('should return user state with settings', async () => {
      // Create user settings
      await serverDB.insert(userSettings).values({
        id: userId,
        general: { fontSize: 14 },
        notification: { inbox: { enabled: false } },
        tts: { voice: 'default' },
      });

      const result = await userModel.getUserState(mockDecryptor);

      expect(result.email).toBe('test@example.com');
      expect(result).toMatchObject({ createdAt: expect.any(Date), fullName: 'Test User', userId });
      expect(result.settings.general).toEqual({ fontSize: 14 });
      expect(result.settings.tts).toEqual({ voice: 'default' });
      expect(result.settings.notification).toEqual({ inbox: { enabled: false } });
    });

    it('should throw UserNotFoundError for non-existent user', async () => {
      const nonExistentUserModel = new UserModel(serverDB, 'non-existent');

      await expect(nonExistentUserModel.getUserState(mockDecryptor)).rejects.toThrow(
        UserNotFoundError,
      );
    });

    it('should handle decryptor errors gracefully', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        keyVaults: 'encrypted-data',
      });

      const failingDecryptor = vi.fn().mockRejectedValue(new Error('Decryption failed'));

      const result = await userModel.getUserState(failingDecryptor);

      expect(result.settings.keyVaults).toEqual({});
    });
  });

  describe('getUserSSOProviders', () => {
    it('should return SSO providers for user', async () => {
      await serverDB.insert(nextauthAccounts).values({
        userId,
        provider: 'google',
        providerAccountId: 'google-123',
        type: 'oauth' as any,
      });

      const result = await userModel.getUserSSOProviders();

      expect(result).toHaveLength(1);
      expect(result[0].provider).toBe('google');
      expect(result[0].providerAccountId).toBe('google-123');
    });

    it('should return empty array when no SSO providers', async () => {
      const result = await userModel.getUserSSOProviders();

      expect(result).toHaveLength(0);
    });
  });

  describe('getUserSettings', () => {
    it('should return user settings', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        general: { fontSize: 14 },
      });

      const result = await userModel.getUserSettings();

      expect(result).toBeDefined();
      expect(result?.general).toEqual({ fontSize: 14 });
    });

    it('should return undefined when no settings exist', async () => {
      const result = await userModel.getUserSettings();

      expect(result).toBeUndefined();
    });
  });

  describe('updateUser', () => {
    it('should update user properties', async () => {
      await userModel.updateUser({
        fullName: 'Updated Name',
        avatar: 'https://example.com/avatar.jpg',
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.fullName).toBe('Updated Name');
      expect(updated?.avatar).toBe('https://example.com/avatar.jpg');
    });

    it('should normalize empty string email to null', async () => {
      await userModel.updateUser({
        email: '',
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.email).toBeNull();
    });

    it('should normalize empty string phone to null', async () => {
      await userModel.updateUser({
        phone: '',
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.phone).toBeNull();
    });

    it('should normalize empty string username to null', async () => {
      await userModel.updateUser({
        username: '  ',
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.username).toBeNull();
    });

    it('should trim username when updating', async () => {
      await userModel.updateUser({
        username: '  myuser  ',
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.username).toBe('myuser');
    });
  });

  describe('advanceLastActiveAt', () => {
    it('should advance lastActiveAt and return the previous activity state', async () => {
      const previousLastActiveAt = new Date('2026-03-01T00:00:00.000Z');
      const currentTime = new Date('2026-05-01T00:00:00.000Z');

      await serverDB
        .update(users)
        .set({ lastActiveAt: previousLastActiveAt })
        .where(eq(users.id, userId));

      await expect(userModel.advanceLastActiveAt(currentTime)).resolves.toMatchObject({
        previousLastActiveAt,
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.lastActiveAt.getTime()).toBe(currentTime.getTime());
    });

    it('should advance lastActiveAt when the previous DB value has microsecond precision', async () => {
      const currentTime = new Date('2026-05-01T00:00:00.000Z');

      await serverDB.execute(sql`
        UPDATE ${users}
        SET last_active_at = '2026-03-01T00:00:00.123456Z'::timestamptz
        WHERE id = ${userId}
      `);

      const user = await UserModel.findById(serverDB, userId);

      expect(user?.lastActiveAt.getTime()).toBe(new Date('2026-03-01T00:00:00.123Z').getTime());

      await expect(userModel.advanceLastActiveAt(currentTime)).resolves.toMatchObject({
        previousLastActiveAt: new Date('2026-03-01T00:00:00.123Z'),
      });

      const updated = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect(updated?.lastActiveAt.getTime()).toBe(currentTime.getTime());
    });
  });

  describe('deleteSetting', () => {
    it('should delete user settings', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        general: { fontSize: 14 },
      });

      await userModel.deleteSetting();

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings).toBeUndefined();
    });
  });

  describe('updateSetting', () => {
    it('should create settings if not exist', async () => {
      await userModel.updateSetting({
        general: { fontSize: 16 },
      });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.general).toEqual({ fontSize: 16 });
    });

    it('should update existing settings', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        general: { fontSize: 14 },
      });

      await userModel.updateSetting({
        general: { fontSize: 18 },
      });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.general).toEqual({ fontSize: 18 });
    });
  });

  describe('mergeToolInterventionSetting', () => {
    it('should create the settings row when none exists', async () => {
      await userModel.mergeToolInterventionSetting({ approvalMode: 'allow-list' });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({ humanIntervention: { approvalMode: 'allow-list' } });
    });

    it('should merge approvalMode while preserving sibling tool keys', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: {
          humanIntervention: { allowList: ['bash/bash'], approvalMode: 'manual' },
          uninstalledBuiltinTools: ['dalle'],
        },
      });

      await userModel.mergeToolInterventionSetting({ approvalMode: 'auto-run' });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        humanIntervention: { allowList: ['bash/bash'], approvalMode: 'auto-run' },
        uninstalledBuiltinTools: ['dalle'],
      });
    });

    it('should union appendAllowList with the stored list, preserving approvalMode', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: { humanIntervention: { allowList: ['bash/bash'], approvalMode: 'auto-run' } },
      });

      await userModel.mergeToolInterventionSetting({
        appendAllowList: ['bash/bash', 'search/search', 'search/search'],
      });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        humanIntervention: {
          allowList: ['bash/bash', 'search/search'],
          approvalMode: 'auto-run',
        },
      });
    });

    it('should not drop either change when two merges overlap (multi-tab race)', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: { humanIntervention: { allowList: ['bash/bash'], approvalMode: 'manual' } },
      });

      // The regression this guards: a JS-side read-merge-write lets both calls
      // read the same snapshot so the last write drops the other change. The
      // atomic SQL merge must land both regardless of interleaving.
      await Promise.all([
        userModel.mergeToolInterventionSetting({ approvalMode: 'auto-run' }),
        userModel.mergeToolInterventionSetting({
          appendAllowList: ['web-browsing/crawlSinglePage'],
        }),
      ]);

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        humanIntervention: {
          allowList: ['bash/bash', 'web-browsing/crawlSinglePage'],
          approvalMode: 'auto-run',
        },
      });
    });
  });

  describe('replaceUninstalledBuiltinToolsSetting', () => {
    it('should create the settings row for the personal scope when none exists', async () => {
      await userModel.replaceUninstalledBuiltinToolsSetting({
        uninstalledBuiltinTools: ['dalle'],
      });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({ uninstalledBuiltinTools: ['dalle'] });
    });

    it('should replace only the workspace slot, preserving other slots and humanIntervention', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: {
          humanIntervention: { approvalMode: 'auto-run' },
          uninstalledBuiltinTools: ['dalle'],
          uninstalledBuiltinToolsByWorkspace: { ws_other: ['calculator'] },
        },
      });

      await userModel.replaceUninstalledBuiltinToolsSetting({
        uninstalledBuiltinTools: ['web-browsing'],
        workspaceId: 'ws_1',
      });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        humanIntervention: { approvalMode: 'auto-run' },
        uninstalledBuiltinTools: ['dalle'],
        uninstalledBuiltinToolsByWorkspace: {
          ws_1: ['web-browsing'],
          ws_other: ['calculator'],
        },
      });
    });

    it('should not drop an approvalMode change when an uninstall write overlaps it', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: { humanIntervention: { approvalMode: 'manual' } },
      });

      // The interleaving from the review: an install/uninstall snapshot-write
      // committing after an approvalMode change used to restore the stale mode.
      // Both writers patch their own key atomically now, so both must land.
      await Promise.all([
        userModel.mergeToolInterventionSetting({ approvalMode: 'auto-run' }),
        userModel.replaceUninstalledBuiltinToolsSetting({ uninstalledBuiltinTools: ['dalle'] }),
      ]);

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        humanIntervention: { approvalMode: 'auto-run' },
        uninstalledBuiltinTools: ['dalle'],
      });
    });
  });

  describe('replaceToolChannelsSetting', () => {
    it('should create the settings row when none exists', async () => {
      await userModel.replaceToolChannelsSetting({ searchProviders: ['exa', 'searxng'] });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({ searchProviders: ['exa', 'searxng'] });
    });

    it('should replace only the given channel list, preserving sibling tool keys', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: {
          crawlerImpls: ['jina'],
          humanIntervention: { approvalMode: 'auto-run' },
          searchProviders: ['searxng', 'exa'],
          uninstalledBuiltinTools: ['dalle'],
        },
      });

      await userModel.replaceToolChannelsSetting({ searchProviders: ['exa'] });

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        crawlerImpls: ['jina'],
        humanIntervention: { approvalMode: 'auto-run' },
        searchProviders: ['exa'],
        uninstalledBuiltinTools: ['dalle'],
      });
    });

    it('should not drop an approvalMode change when a channel write overlaps it', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        tool: { humanIntervention: { approvalMode: 'manual' } },
      });

      await Promise.all([
        userModel.mergeToolInterventionSetting({ approvalMode: 'auto-run' }),
        userModel.replaceToolChannelsSetting({ crawlerImpls: ['naive', 'jina'] }),
      ]);

      const settings = await serverDB.query.userSettings.findFirst({
        where: eq(userSettings.id, userId),
      });

      expect(settings?.tool).toEqual({
        crawlerImpls: ['naive', 'jina'],
        humanIntervention: { approvalMode: 'auto-run' },
      });
    });
  });

  describe('updatePreference', () => {
    it('should update user preference', async () => {
      await userModel.updatePreference({
        telemetry: false,
      });

      const user = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      expect((user?.preference as UserPreference)?.telemetry).toBe(false);
    });

    it('should merge with existing preference', async () => {
      await serverDB
        .update(users)
        .set({ preference: { telemetry: true, useCmdEnterToSend: true } })
        .where(eq(users.id, userId));

      await userModel.updatePreference({
        telemetry: false,
      });

      const user = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const preference = user?.preference as UserPreference;
      expect(preference?.telemetry).toBe(false);
      expect(preference?.useCmdEnterToSend).toBe(true);
    });

    it('should do nothing for non-existent user', async () => {
      const nonExistentUserModel = new UserModel(serverDB, 'non-existent');

      await expect(
        nonExistentUserModel.updatePreference({ telemetry: false }),
      ).resolves.toBeUndefined();
    });
  });

  describe('updateGuide', () => {
    it('should update user guide preference', async () => {
      await userModel.updateGuide({
        moveSettingsToAvatar: true,
      });

      const user = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const preference = user?.preference as UserPreference;
      expect(preference?.guide?.moveSettingsToAvatar).toBe(true);
    });

    it('should handle user with null preference (preference || {} fallback)', async () => {
      // Ensure user has null preference
      await serverDB.update(users).set({ preference: null }).where(eq(users.id, userId));

      await userModel.updateGuide({
        moveSettingsToAvatar: true,
      });

      const user = await serverDB.query.users.findFirst({
        where: eq(users.id, userId),
      });

      const preference = user?.preference as UserPreference;
      expect(preference?.guide?.moveSettingsToAvatar).toBe(true);
    });

    it('should do nothing for non-existent user', async () => {
      const nonExistentUserModel = new UserModel(serverDB, 'non-existent');

      await expect(
        nonExistentUserModel.updateGuide({ moveSettingsToAvatar: true }),
      ).resolves.toBeUndefined();
    });
  });

  describe('getUserSettingsDefaultAgentConfig', () => {
    it('should return defaultAgent config when settings exist', async () => {
      await serverDB.insert(userSettings).values({
        id: userId,
        defaultAgent: { model: 'gpt-4' } as any,
      });

      const result = await userModel.getUserSettingsDefaultAgentConfig();

      expect(result).toEqual({ model: 'gpt-4' });
    });

    it('should return undefined when no settings exist', async () => {
      const result = await userModel.getUserSettingsDefaultAgentConfig();

      expect(result).toBeUndefined();
    });
  });

  describe('static methods', () => {
    describe('makeSureUserExist', () => {
      it('should create user if not exists', async () => {
        await UserModel.makeSureUserExist(serverDB, 'new-user-id');

        const user = await serverDB.query.users.findFirst({
          where: eq(users.id, 'new-user-id'),
        });

        expect(user).toBeDefined();
      });

      it('should not throw if user already exists', async () => {
        await expect(UserModel.makeSureUserExist(serverDB, userId)).resolves.not.toThrow();
      });
    });

    describe('createUser', () => {
      it('should create a new user', async () => {
        const result = await UserModel.createUser(serverDB, {
          id: 'brand-new-user',
          email: 'new@example.com',
        });

        expect(result.duplicate).toBe(false);
        expect(result.user?.id).toBe('brand-new-user');
        expect(result.user?.email).toBe('new@example.com');
      });

      it('should return duplicate flag for existing user', async () => {
        const result = await UserModel.createUser(serverDB, {
          id: userId,
          email: 'duplicate@example.com',
        });

        expect(result.duplicate).toBe(true);
      });
    });

    describe('deleteUser', () => {
      it('commits linked topicless messages before a pause and resumes the remainder', async () => {
        await serverDB.insert(agents).values({ id: 'topicless-agent', userId });
        await serverDB.insert(sessions).values({ id: 'topicless-session', userId });
        await serverDB.insert(chatGroups).values({ id: 'topicless-group', userId });
        await serverDB.insert(messages).values(
          Array.from({ length: 5 }, (_, index) => ({
            agentId: 'topicless-agent',
            groupId: 'topicless-group',
            sessionId: 'topicless-session',
            id: `linked-topicless-${index}`,
            role: 'user',
            userId,
          })),
        );
        let checks = 0;
        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, {
            batchSize: 2,
            shouldContinue: () => ++checks <= 1,
          }),
        ).resolves.toBe(false);
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.userId, userId) }),
        ).toHaveLength(3);
        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, { batchSize: 2 }),
        ).resolves.toBe(true);
        expect(
          await serverDB.query.users.findFirst({ where: eq(users.id, userId) }),
        ).toBeUndefined();
      });

      it('rolls back earlier cascades when the shared final deadline is exhausted', async () => {
        await serverDB
          .insert(goals)
          .values({ id: 'deadline-goal', title: 'Keep on rollback', userId });
        let elapsed = 0;
        const now = vi.spyOn(Date, 'now').mockImplementation(() => elapsed);
        const transaction = serverDB.transaction.bind(serverDB);
        const transactionSpy = vi.spyOn(serverDB, 'transaction').mockImplementation((callback) =>
          transaction(async (tx) => {
            const execute = tx.execute.bind(tx);
            vi.spyOn(tx, 'execute').mockImplementation((...args) => {
              const result = execute(...args);
              elapsed += 60;
              return result;
            });
            return callback(tx);
          }),
        );
        try {
          await expect(
            UserModel.deleteUser(serverDB, userId, { transactionTimeoutMs: 100 }),
          ).rejects.toThrow('transaction deadline exceeded');
        } finally {
          now.mockRestore();
          transactionSpy.mockRestore();
        }
        expect(
          await serverDB.query.goals.findFirst({ where: eq(goals.id, 'deadline-goal') }),
        ).toBeDefined();
        expect(await serverDB.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined();
      });

      it('preserves linked topicless rows when a transfer appears after selection', async () => {
        await serverDB.insert(agents).values({ id: 'pending-topicless-agent', userId });
        await serverDB.insert(messages).values({
          id: 'pending-topicless-message',
          agentId: 'pending-topicless-agent',
          role: 'user',
          userId,
        });
        const guard = vi
          .spyOn(AgentTransferJobModel, 'hasPendingJobTouchingUser')
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        try {
          await expect(
            UserModel.deleteUserInBatches(serverDB, userId, { batchSize: 1 }),
          ).rejects.toThrow(AGENT_TRANSFER_PENDING_OWNER_DELETE);
        } finally {
          guard.mockRestore();
        }
        expect(
          await serverDB.query.messages.findFirst({
            where: eq(messages.id, 'pending-topicless-message'),
          }),
        ).toBeDefined();
      });
      it.each([0, Number.NaN, 1.5, 2_147_483_648])(
        'rejects invalid batched statement timeout %s before deleting user data',
        async (timeout) => {
          await serverDB.insert(messages).values({
            id: 'message-invalid-timeout',
            role: 'user',
            userId,
          });

          await expect(
            UserModel.deleteUserInBatches(serverDB, userId, {
              batchSize: 1,
              finalStatementTimeoutMs: timeout,
            }),
          ).rejects.toThrow(
            'Account deletion statement timeout must be between 1 and 2147483647 milliseconds',
          );

          expect(
            await serverDB.query.users.findFirst({ where: eq(users.id, userId) }),
          ).toBeDefined();
          expect(
            await serverDB.query.messages.findFirst({
              where: eq(messages.id, 'message-invalid-timeout'),
            }),
          ).toBeDefined();
        },
      );

      it('commits message batches and resumes after the final transfer guard blocks deletion', async () => {
        await serverDB.insert(topics).values({ id: 'topic-batched-delete', userId });
        await serverDB.insert(messages).values(
          Array.from({ length: 5 }, (_, index) => ({
            id: `message-batched-delete-${index}`,
            role: 'user',
            topicId: 'topic-batched-delete',
            userId,
          })),
        );

        const pendingTransfer = vi
          .spyOn(AgentTransferJobModel, 'hasPendingJobTouchingUser')
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        try {
          await expect(
            UserModel.deleteUserInBatches(serverDB, userId, {
              batchSize: 2,
              finalStatementTimeoutMs: 120_000,
            }),
          ).rejects.toThrow();
        } finally {
          pendingTransfer.mockRestore();
        }

        expect(await serverDB.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined();
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.userId, userId) }),
        ).toEqual([]);

        await UserModel.deleteUserInBatches(serverDB, userId, {
          batchSize: 2,
          finalStatementTimeoutMs: 120_000,
        });

        expect(
          await serverDB.query.users.findFirst({ where: eq(users.id, userId) }),
        ).toBeUndefined();
        expect(await serverDB.query.topics.findMany({ where: eq(topics.userId, userId) })).toEqual(
          [],
        );
      });

      it('stops between committed batches and resumes without repeating completed work', async () => {
        await serverDB.insert(messages).values(
          Array.from({ length: 5 }, (_, index) => ({
            id: `message-deadline-${index}`,
            role: 'user',
            userId,
          })),
        );
        let checks = 0;

        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, {
            batchSize: 2,
            shouldContinue: () => ++checks <= 2,
          }),
        ).resolves.toBe(false);

        expect(await serverDB.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined();
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.userId, userId) }),
        ).toHaveLength(1);

        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, { batchSize: 2 }),
        ).resolves.toBe(true);
        expect(
          await serverDB.query.users.findFirst({ where: eq(users.id, userId) }),
        ).toBeUndefined();
      });

      it('preserves a topic and its remaining messages after ownership moves between batches', async () => {
        const topicId = 'topic-transferred-during-delete';
        await serverDB.insert(topics).values({ id: topicId, userId });
        await serverDB.insert(messages).values(
          Array.from({ length: 3 }, (_, index) => ({
            id: `message-transferred-during-delete-${index}`,
            role: 'user',
            topicId,
            userId,
          })),
        );
        let checks = 0;

        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, {
            batchSize: 1,
            shouldContinue: () => ++checks <= 3,
          }),
        ).resolves.toBe(false);

        await serverDB.update(topics).set({ userId: otherUserId }).where(eq(topics.id, topicId));
        await serverDB
          .update(messages)
          .set({ userId: otherUserId })
          .where(eq(messages.topicId, topicId));

        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, { batchSize: 1 }),
        ).resolves.toBe(true);
        expect(
          await serverDB.query.topics.findFirst({ where: eq(topics.id, topicId) }),
        ).toBeDefined();
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.topicId, topicId) }),
        ).toHaveLength(1);
      });

      it('drains multiple small topics in one committed topic batch', async () => {
        const topicIds = Array.from({ length: 3 }, (_, index) => `topic-small-batch-${index}`);
        await serverDB.insert(topics).values(topicIds.map((id) => ({ id, userId })));
        await serverDB.insert(messages).values(
          topicIds.map((topicId, index) => ({
            id: `message-small-batch-${index}`,
            role: 'user',
            topicId,
            userId,
          })),
        );
        let checks = 0;

        await expect(
          UserModel.deleteUserInBatches(serverDB, userId, {
            batchSize: 10,
            shouldContinue: () => ++checks <= 2,
          }),
        ).resolves.toBe(false);

        expect(await serverDB.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined();
        expect(await serverDB.query.topics.findMany({ where: eq(topics.userId, userId) })).toEqual(
          [],
        );
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.userId, userId) }),
        ).toEqual([]);
      });

      it('stops before a topic batch when a transfer becomes pending after the initial guard', async () => {
        const topicId = 'topic-transfer-started-during-delete';
        await serverDB.insert(topics).values({ id: topicId, userId });
        await serverDB.insert(messages).values({
          id: 'message-transfer-started-during-delete',
          role: 'user',
          topicId,
          userId,
        });

        const pendingTransfer = vi
          .spyOn(AgentTransferJobModel, 'hasPendingJobTouchingUser')
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);
        try {
          await expect(
            UserModel.deleteUserInBatches(serverDB, userId, { batchSize: 1 }),
          ).rejects.toThrow(AGENT_TRANSFER_PENDING_OWNER_DELETE);
        } finally {
          pendingTransfer.mockRestore();
        }

        expect(
          await serverDB.query.topics.findFirst({ where: eq(topics.id, topicId) }),
        ).toBeDefined();
        expect(
          await serverDB.query.messages.findFirst({
            where: eq(messages.id, 'message-transfer-started-during-delete'),
          }),
        ).toBeDefined();
      });

      it('should delete a user', async () => {
        await UserModel.deleteUser(serverDB, userId);

        const user = await serverDB.query.users.findFirst({
          where: eq(users.id, userId),
        });

        expect(user).toBeUndefined();
      });

      it('deletes a user whose goal decision also references the user', async () => {
        const [goal] = await serverDB
          .insert(goals)
          .values({ title: 'Delete account regression', userId })
          .returning();
        const [node] = await serverDB
          .insert(goalNodes)
          .values({ goalId: goal.id, kind: 'decision', title: 'Confirm deletion' })
          .returning();
        await serverDB.insert(goalNodeDecisions).values({
          authority: 'user',
          nodeId: node.id,
          question: 'Delete this account?',
          requestedUserId: userId,
        });

        await UserModel.deleteUser(serverDB, userId);

        expect(
          await serverDB.query.users.findFirst({ where: eq(users.id, userId) }),
        ).toBeUndefined();
        expect(
          await serverDB.query.goals.findFirst({ where: eq(goals.id, goal.id) }),
        ).toBeUndefined();
        expect(
          await serverDB.query.goalNodes.findFirst({ where: eq(goalNodes.id, node.id) }),
        ).toBeUndefined();
        expect(
          await serverDB.query.goalNodeDecisions.findFirst({
            where: eq(goalNodeDecisions.nodeId, node.id),
          }),
        ).toBeUndefined();
      });

      it('purges share-visitor topics and messages when the visitor is deleted', async () => {
        // Visitor conversations live under the CREATOR's userId with
        // topics.senderId = visitor. There is no FK from topics.senderId to
        // users, so the users cascade cannot reach them; deleteUser must
        // clean them up explicitly.
        const creatorId = userId;
        const visitorId = otherUserId;
        const visitorTopicId = 'topic-share-visitor';
        const creatorTopicId = 'topic-creator-own';

        await serverDB.insert(topics).values([
          { id: visitorTopicId, senderId: visitorId, title: 'visitor chat', userId: creatorId },
          { id: creatorTopicId, title: 'creator own chat', userId: creatorId },
        ]);
        await serverDB.insert(messages).values([
          {
            content: 'hello from visitor',
            id: 'msg-visitor-1',
            role: 'user',
            topicId: visitorTopicId,
            userId: creatorId,
          },
        ]);

        await UserModel.deleteUser(serverDB, visitorId);

        const remainingTopics = await serverDB.query.topics.findMany();
        expect(remainingTopics.map((t) => t.id).sort()).toEqual([creatorTopicId]);

        const remainingMessages = await serverDB.query.messages.findMany();
        expect(remainingMessages).toHaveLength(0);

        const creator = await serverDB.query.users.findFirst({
          where: eq(users.id, creatorId),
        });
        expect(creator).toBeDefined();
      });

      it('batches messages in a share-visitor topic without deleting the host account', async () => {
        await serverDB.insert(topics).values({
          id: 'topic-visitor-batched',
          senderId: otherUserId,
          userId,
        });
        await serverDB.insert(messages).values(
          Array.from({ length: 5 }, (_, index) => ({
            id: `message-visitor-batched-${index}`,
            role: 'user',
            topicId: 'topic-visitor-batched',
            userId,
          })),
        );

        await UserModel.deleteUserInBatches(serverDB, otherUserId, { batchSize: 2 });

        expect(await serverDB.query.users.findFirst({ where: eq(users.id, userId) })).toBeDefined();
        expect(
          await serverDB.query.topics.findFirst({ where: eq(topics.id, 'topic-visitor-batched') }),
        ).toBeUndefined();
        expect(
          await serverDB.query.messages.findMany({ where: eq(messages.userId, userId) }),
        ).toEqual([]);
      });
    });

    describe('findById', () => {
      it('should find user by id', async () => {
        const user = await UserModel.findById(serverDB, userId);

        expect(user).toBeDefined();
        expect(user?.email).toBe('test@example.com');
      });

      it('should return undefined for non-existent user', async () => {
        const user = await UserModel.findById(serverDB, 'non-existent');

        expect(user).toBeUndefined();
      });
    });

    describe('findByUsername', () => {
      it('should find user by username', async () => {
        await serverDB.update(users).set({ username: 'testuser' }).where(eq(users.id, userId));

        const user = await UserModel.findByUsername(serverDB, 'testuser');

        expect(user).toBeDefined();
        expect(user?.id).toBe(userId);
      });

      it('should return null for empty/whitespace username', async () => {
        const result = await UserModel.findByUsername(serverDB, '   ');

        expect(result).toBeNull();
      });

      it('should trim username before searching', async () => {
        await serverDB.update(users).set({ username: 'testuser' }).where(eq(users.id, userId));

        const user = await UserModel.findByUsername(serverDB, '  testuser  ');

        expect(user).toBeDefined();
        expect(user?.id).toBe(userId);
      });

      it('should return undefined for non-existent username', async () => {
        const user = await UserModel.findByUsername(serverDB, 'nonexistent');

        expect(user).toBeUndefined();
      });
    });

    describe('findByEmail', () => {
      it('should find user by email', async () => {
        const user = await UserModel.findByEmail(serverDB, 'test@example.com');

        expect(user).toBeDefined();
        expect(user?.id).toBe(userId);
      });

      it('should return undefined for non-existent email', async () => {
        const user = await UserModel.findByEmail(serverDB, 'nonexistent@example.com');

        expect(user).toBeUndefined();
      });
    });

    describe('getDisplayInfoByIds', () => {
      it('should return empty array for empty ids without querying', async () => {
        const result = await UserModel.getDisplayInfoByIds(serverDB, []);
        expect(result).toEqual([]);
      });

      it('should return only display columns (name + avatar), never settings', async () => {
        await serverDB
          .update(users)
          .set({ avatar: 'avatar.png', username: 'tester' })
          .where(eq(users.id, userId));

        const result = await UserModel.getDisplayInfoByIds(serverDB, [userId, otherUserId]);

        const byId = new Map(result.map((r) => [r.id, r]));
        expect(byId.get(userId)).toEqual({
          avatar: 'avatar.png',
          fullName: 'Test User',
          id: userId,
          username: 'tester',
        });
        // otherUserId was inserted with only an email — name fields stay null.
        expect(byId.get(otherUserId)).toEqual({
          avatar: null,
          fullName: null,
          id: otherUserId,
          username: null,
        });
        // The row must not leak email or any non-display column.
        expect(Object.keys(result[0])).toEqual(['avatar', 'fullName', 'id', 'username']);
      });

      it('should skip ids that do not exist', async () => {
        const result = await UserModel.getDisplayInfoByIds(serverDB, [userId, 'ghost']);
        expect(result.map((r) => r.id)).toEqual([userId]);
      });
    });

    describe('getEmailsByIds', () => {
      it('should return empty array for empty ids without querying', async () => {
        expect(await UserModel.getEmailsByIds(serverDB, [])).toEqual([]);
      });

      it('should return id + email pairs only', async () => {
        const result = await UserModel.getEmailsByIds(serverDB, [userId]);
        expect(result).toHaveLength(1);
        expect(Object.keys(result[0]).sort()).toEqual(['email', 'id']);
        expect(result[0].id).toBe(userId);
      });
    });

    describe('getUserApiKeys', () => {
      it('should return decrypted API keys', async () => {
        await serverDB.insert(userSettings).values({
          id: userId,
          keyVaults: 'encrypted-keys',
        });

        const decryptor = vi.fn().mockResolvedValue({
          openai: 'sk-xxx',
        });

        const result = await UserModel.getUserApiKeys(serverDB, userId, decryptor);

        expect(decryptor).toHaveBeenCalledWith('encrypted-keys', userId);
        expect(result).toEqual({ openai: 'sk-xxx' });
      });

      it('should throw UserNotFoundError when settings not found', async () => {
        await expect(
          UserModel.getUserApiKeys(serverDB, 'non-existent', mockDecryptor),
        ).rejects.toThrow(UserNotFoundError);
      });
    });

    describe('listUsersForMemoryExtractor', () => {
      it('should paginate users by createdAt and id', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'u1', createdAt: new Date('2024-01-01T00:00:00Z') },
          { id: 'u2', createdAt: new Date('2024-01-02T00:00:00Z') },
          { id: 'u3', createdAt: new Date('2024-01-03T00:00:00Z') },
        ]);

        const page1 = await UserModel.listUsersForMemoryExtractor(serverDB, { limit: 1 });
        expect(page1.map((u) => u.id)).toEqual(['u1']);

        const cursor: ListUsersForMemoryExtractorCursor = {
          createdAt: page1[0].createdAt,
          id: page1[0].id,
        };

        const page2 = await UserModel.listUsersForMemoryExtractor(serverDB, { cursor, limit: 10 });
        expect(page2.map((u) => u.id)).toEqual(['u2', 'u3']);
      });

      it('should filter by whitelist when provided', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'user-a', createdAt: new Date('2024-01-01T00:00:00Z') },
          { id: 'user-b', createdAt: new Date('2024-01-02T00:00:00Z') },
          { id: 'user-c', createdAt: new Date('2024-01-03T00:00:00Z') },
          { id: 'user-d', createdAt: new Date('2024-01-04T00:00:00Z') },
        ]);

        const result = await UserModel.listUsersForMemoryExtractor(serverDB, {
          whitelist: ['user-b', 'user-d'],
        });

        expect(result.map((u) => u.id)).toEqual(['user-b', 'user-d']);
      });

      it('should combine whitelist with cursor', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'user-a', createdAt: new Date('2024-01-01T00:00:00Z') },
          { id: 'user-b', createdAt: new Date('2024-01-02T00:00:00Z') },
          { id: 'user-c', createdAt: new Date('2024-01-03T00:00:00Z') },
          { id: 'user-d', createdAt: new Date('2024-01-04T00:00:00Z') },
        ]);

        const result = await UserModel.listUsersForMemoryExtractor(serverDB, {
          cursor: { createdAt: new Date('2024-01-02T00:00:00Z'), id: 'user-b' },
          whitelist: ['user-a', 'user-c', 'user-d'],
        });

        // Only users in whitelist that are after cursor
        expect(result.map((u) => u.id)).toEqual(['user-c', 'user-d']);
      });

      it('should return all users when whitelist is empty array', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'user-1', createdAt: new Date('2024-01-01T00:00:00Z') },
          { id: 'user-2', createdAt: new Date('2024-01-02T00:00:00Z') },
        ]);

        const result = await UserModel.listUsersForMemoryExtractor(serverDB, {
          whitelist: [],
        });

        // Empty whitelist should not filter (same as no whitelist)
        expect(result.map((u) => u.id)).toEqual(['user-1', 'user-2']);
      });
    });

    describe('listUsersForHourlyMemoryExtractor', () => {
      it('should return only users with memory enabled and at least one chatted topic', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'u1', createdAt: new Date('2024-01-01T00:00:00Z') }, // no settings => enabled
          { id: 'u2', createdAt: new Date('2024-01-02T00:00:00Z') }, // memory disabled
          { id: 'u3', createdAt: new Date('2024-01-03T00:00:00Z') }, // no messages
          { id: 'u4', createdAt: new Date('2024-01-04T00:00:00Z') }, // assistant-only messages
          { id: 'u5', createdAt: new Date('2024-01-05T00:00:00Z') }, // enabled + chatted
        ]);

        await serverDB.insert(userSettings).values([
          { id: 'u2', memory: { enabled: false } },
          { id: 'u3', memory: { enabled: true } },
          { id: 'u4', memory: { enabled: true } },
          { id: 'u5', memory: { enabled: true } },
        ]);

        await serverDB.insert(topics).values([
          { id: 't1', userId: 'u1' },
          { id: 't2', userId: 'u2' },
          { id: 't3', userId: 'u3' },
          { id: 't4', userId: 'u4' },
          { id: 't5', userId: 'u5' },
        ]);

        await serverDB.insert(messages).values([
          { id: 'm1', role: 'user', topicId: 't1', userId: 'u1' },
          { id: 'm2', role: 'user', topicId: 't2', userId: 'u2' },
          { id: 'm4', role: 'assistant', topicId: 't4', userId: 'u4' },
          { id: 'm5', role: 'user', topicId: 't5', userId: 'u5' },
        ]);

        const result = await UserModel.listUsersForHourlyMemoryExtractor(serverDB);

        expect(result.map((u) => u.id)).toEqual(['u1', 'u5']);
      });

      it('should exclude banned users', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'active', createdAt: new Date('2024-01-01T00:00:00Z') },
          { banned: true, id: 'banned', createdAt: new Date('2024-01-02T00:00:00Z') },
        ]);
        await serverDB.insert(topics).values([
          { id: 'topic-active', userId: 'active' },
          { id: 'topic-banned', userId: 'banned' },
        ]);
        await serverDB.insert(messages).values([
          { id: 'msg-active', role: 'user', topicId: 'topic-active', userId: 'active' },
          { id: 'msg-banned', role: 'user', topicId: 'topic-banned', userId: 'banned' },
        ]);

        const result = await UserModel.listUsersForHourlyMemoryExtractor(serverDB);

        expect(result.map((u) => u.id)).toEqual(['active']);
        expect(await UserModel.isBanned(serverDB, 'banned')).toBe(true);
        expect(await UserModel.isBanned(serverDB, 'active')).toBe(false);
      });

      it('should support whitelist and cursor pagination', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values([
          { id: 'user-a', createdAt: new Date('2024-01-01T00:00:00Z') },
          { id: 'user-b', createdAt: new Date('2024-01-02T00:00:00Z') },
          { id: 'user-c', createdAt: new Date('2024-01-03T00:00:00Z') },
        ]);

        await serverDB.insert(topics).values([
          { id: 'topic-a', userId: 'user-a' },
          { id: 'topic-b', userId: 'user-b' },
          { id: 'topic-c', userId: 'user-c' },
        ]);

        await serverDB.insert(messages).values([
          { id: 'msg-a', role: 'user', topicId: 'topic-a', userId: 'user-a' },
          { id: 'msg-b', role: 'user', topicId: 'topic-b', userId: 'user-b' },
          { id: 'msg-c', role: 'user', topicId: 'topic-c', userId: 'user-c' },
        ]);

        const result = await UserModel.listUsersForHourlyMemoryExtractor(serverDB, {
          cursor: { createdAt: new Date('2024-01-02T00:00:00Z'), id: 'user-b' },
          whitelist: ['user-a', 'user-c'],
        });

        expect(result.map((u) => u.id)).toEqual(['user-c']);
      });
    });

    describe('getInfoForAIGeneration', () => {
      it('should return user info with language preference', async () => {
        await serverDB.insert(userSettings).values({
          id: userId,
          general: { responseLanguage: 'zh-CN' },
        });

        const result = await UserModel.getInfoForAIGeneration(serverDB, userId);

        expect(result.userName).toBe('Test User');
        expect(result.preferredReplyLanguage).toBe('zh-CN');
      });

      it('should omit the language for a user without a preference', async () => {
        const result = await UserModel.getInfoForAIGeneration(serverDB, userId);

        expect(result.preferredReplyLanguage).toBeUndefined();
      });

      it('should use firstName when fullName is not available', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values({
          id: userId,
          firstName: 'John',
        });

        const result = await UserModel.getInfoForAIGeneration(serverDB, userId);

        expect(result.userName).toBe('John');
      });

      it('should default to User when no name is available', async () => {
        await serverDB.delete(users);
        await serverDB.insert(users).values({
          id: userId,
        });

        const result = await UserModel.getInfoForAIGeneration(serverDB, userId);

        expect(result.userName).toBe('User');
      });

      it('should handle non-existent user', async () => {
        const result = await UserModel.getInfoForAIGeneration(serverDB, 'non-existent-user');

        expect(result.userName).toBe('User');
        expect(result.responseLanguage).toBe('en-US');
      });
    });

    describe('getUserPreference', () => {
      it('should return user preference after update', async () => {
        await serverDB
          .update(users)
          .set({ preference: { telemetry: true, useCmdEnterKey: false } })
          .where(eq(users.id, userId));

        const result = await userModel.getUserPreference();
        expect(result).toBeDefined();
        expect(result).toMatchObject({ telemetry: true, useCmdEnterKey: false });
      });

      it('should return default preference for existing user', async () => {
        const result = await userModel.getUserPreference();
        expect(result).toBeDefined();
      });

      it('should return undefined for non-existent user', async () => {
        const nonExistentModel = new UserModel(serverDB, 'non-existent-user');
        const result = await nonExistentModel.getUserPreference();
        expect(result).toBeUndefined();
      });
    });
  });
});
