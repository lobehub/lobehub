import { isDesktop } from '@lobechat/const';
import type { UserGeneralConfig } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import type { ReplicaSlice } from 'local-replica/zustand';
import useSWR from 'swr';
import { type SWRResponse } from 'swr';
import { type PartialDeep } from 'type-fest';

import { DEFAULT_PREFERENCE } from '@/const/user';
import { TASK_TEMPLATE_DAILY_RECOMMEND_REPLICA } from '@/features/RecommendTaskTemplates/const';
import { analyticsClient } from '@/libs/analytics/client';
import {
  cacheScope,
  createReplicaSlice,
  identityScopeOf,
  type ReplicaLens,
  type ReplicaSyncResult,
  revalidateReplica,
} from '@/libs/replica';
import { userKeys } from '@/libs/swr/keys';
import { userService } from '@/services/user';
import { type StoreSetter } from '@/store/types';
import { type UserStore } from '@/store/user';
import { type GlobalServerConfig } from '@/types/serverConfig';
import { type LobeUser, type UserInitializationState } from '@/types/user';
import { type UserSettings } from '@/types/user/settings';
import { merge } from '@/utils/merge';
import { setNamespace } from '@/utils/storeDebug';

import { writeUserDisplaySnapshot } from '../../displaySnapshot';
import { userGeneralSettingsSelectors } from '../settings/selectors';
import type { CommonState } from './initialState';
import { createUserStateResource, toPersistedUserState, USER_STATE_KEY } from './projection';

const n = setNamespace('common');

/**
 * The fields the bootstrap projection owns. Resetting drops the replica view
 * (so an identity switch re-gates on the new identity's response) without
 * touching `user` / `settings` / `preference`, which other slices also write.
 */
const EMPTY_BOOTSTRAP: Partial<CommonState> = {
  isUserStateInit: false,
  isUserStateInitError: undefined,
  userState: undefined,
};

const USER_STATE_PARAMS = {} as Record<string, never>;

type UserStateReplica = ReplicaSlice<UserStore, Record<string, never>, UserInitializationState>;

/**
 * Common actions
 */

type Setter = StoreSetter<UserStore>;
export const createCommonSlice = (set: Setter, get: () => UserStore, _api?: unknown) =>
  new CommonActionImpl(set, get, _api);

export class CommonActionImpl {
  readonly #get: () => UserStore;
  readonly #set: Setter;
  /**
   * Replica of the bootstrap payload; the flat flags below are its view.
   * Created on first use — the resource lives on the user store, which the
   * replica wiring itself reads back (see `createUserStateResource`).
   */
  #userState?: UserStateReplica;
  /**
   * The server config of the current app instance. It is not part of the
   * replica value (it is a boot-time global, not user data), so the projection
   * reads it from the latest `useInitUserState` call.
   */
  #serverConfig?: GlobalServerConfig;

  constructor(set: Setter, get: () => UserStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  /**
   * Project the confirmed bootstrap payload onto the flat store fields every
   * selector already reads. Mirrors the previous hand-written `#set` block.
   */
  #project = (state: UserStore, data: UserInitializationState): Partial<UserStore> => {
    // merge settings
    const serverSettings: PartialDeep<UserSettings> = {
      defaultAgent: this.#serverConfig?.defaultAgent,
      image: this.#serverConfig?.image,
      systemAgent: this.#serverConfig?.systemAgent,
    };

    const defaultSettings = merge(state.defaultSettings, serverSettings);

    // merge preference
    const isEmpty = Object.keys(data.preference || {}).length === 0;
    const preference = isEmpty ? DEFAULT_PREFERENCE : data.preference;

    // if there is avatar or userId (from client DB), update it into user
    const user =
      data.avatar || data.userId
        ? merge(state.user, {
            avatar: data.avatar,
            bio: data.bio,
            email: data.email,
            firstName: data.firstName,
            fullName: data.fullName,
            id: data.userId,
            interests: data.interests,
            latestName: data.lastName,
            username: data.username,
          } as LobeUser)
        : state.user;

    return {
      defaultSettings,
      isFreePlan: data.isFreePlan,
      isIdentityResolved: true,
      isOnboard: data.isOnboard,
      isShowPWAGuide: data.canEnablePWAGuide,
      isSignedIn: Boolean(data.userId) || state.isSignedIn,
      isUserCanEnableTrace: data.canEnableTrace,
      isUserHasConversation: data.hasConversation,
      isUserStateInit: true,
      isUserStateInitError: undefined,
      onboarding: data.onboarding,
      preference,
      referralStatus: data.referralStatus,
      settings: data.settings || {},
      subscriptionPlan: data.subscriptionPlan,
      user,
      userState: data,
    };
  };

  #ensureUserState = (): UserStateReplica => {
    if (!this.#userState) {
      const view: ReplicaLens<UserStore, UserInitializationState> = {
        clear: () => EMPTY_BOOTSTRAP,
        get: (state) => state.userState,
        keys: (state) => (state.userState ? [USER_STATE_KEY] : []),
        set: (state, _key, data) => (data ? this.#project(state, data) : EMPTY_BOOTSTRAP),
      };

      this.#userState = createReplicaSlice(createUserStateResource(), {
        actionPrefix: n('userState'),
        fetcher: () => userService.getUserState(cacheScope.get()),
        get: this.#get,
        // An unchanged payload must not re-render every `user` / `settings`
        // consumer on a refresh.
        merge: (incoming, confirmed) => (isEqual(incoming, confirmed) ? undefined : incoming),
        set: this.#set,
        stateKey: 'userStateReplica',
        toPersisted: toPersistedUserState,
        view,
      });
    }

    return this.#userState;
  };

  /** Drop the payload persisted for `userId` (desktop) once that user signs out. */
  clearPersistedUserState = async (userId: string | undefined): Promise<void> => {
    if (!userId) return;
    await this.#ensureUserState().clearScope(identityScopeOf(userId));
  };

  /**
   * Resolve the identity from the server-rendered bootstrap, whose session the
   * server already verified, so the cache scope and the user-state sync do not
   * wait for the client's session check. The bootstrap payload itself still
   * arrives through the sync (`userService.getUserState`).
   */
  adoptBootstrapIdentity = (userId: string): void => {
    const { user } = this.#get();
    this.#set(
      {
        isLoaded: true,
        isSignedIn: true,
        user: user?.id === userId ? user : ({ id: userId } as LobeUser),
      },
      false,
      n('adoptBootstrapIdentity'),
    );
  };

  /**
   * Re-run the bootstrap fetch for the active identity. The replica owns the
   * request, so `revalidate` only matches the current scope's entry — a switch
   * that is still in flight is never answered with another identity's payload.
   */
  refreshUserState = async (): Promise<void> => {
    await this.#ensureUserState().revalidate();
  };

  updateAvatar = async (avatar: string): Promise<void> => {
    await userService.updateAvatar(avatar);
    await this.#get().refreshUserState();
  };

  updateBio = async (bio: string): Promise<void> => {
    const trimmed = bio.trim();
    const previousUser = this.#get().user;
    if (previousUser) {
      this.#set(
        { user: { ...previousUser, bio: trimmed || null } },
        false,
        n('updateBio/optimistic'),
      );
    }
    try {
      await userService.updateBio(trimmed);
      await this.#get().refreshUserState();
    } catch (error) {
      if (previousUser) {
        this.#set({ user: previousUser }, false, n('updateBio/rollback'));
      }
      throw error;
    }
  };

  updateFullName = async (fullName: string): Promise<void> => {
    await userService.updateFullName(fullName);
    await this.#get().refreshUserState();
  };

  /**
   * Optimistic: the interests row repaints before the write resolves. There is
   * no list to reconcile — only this one user field — so it patches `user`
   * directly and lets the bootstrap revalidation confirm it.
   */
  updateInterests = async (interests: string[]): Promise<void> => {
    const previousUser = this.#get().user;
    if (previousUser) {
      this.#set({ user: { ...previousUser, interests } }, false, n('updateInterests/optimistic'));
    }
    await userService.updateInterests(interests);
    // Recommendations are ranked by interests, which stay out of their sync key.
    void revalidateReplica({
      name: TASK_TEMPLATE_DAILY_RECOMMEND_REPLICA,
      scope: cacheScope,
    }).catch((error) => {
      console.error('[taskTemplate:recommendationCache:invalidate]', error);
    });
    await this.#get().refreshUserState();
  };

  updateKeyVaultConfig = async (provider: string, config: any): Promise<void> => {
    await this.#get().setSettings({ keyVaults: { [provider]: config } });
  };

  updateUsername = async (username: string): Promise<void> => {
    await userService.updateUsername(username);
    await this.#get().refreshUserState();
  };

  useCheckTrace = (shouldFetch: boolean): SWRResponse<any> => {
    return useSWR<boolean>(
      shouldFetch ? userKeys.checkTrace() : null,
      () => {
        const telemetry = userGeneralSettingsSelectors.telemetry(this.#get());

        // if user have set the telemetry, return false
        if (typeof telemetry === 'boolean') return Promise.resolve(false);

        return Promise.resolve(this.#get().isUserCanEnableTrace);
      },
      {
        revalidateOnFocus: false,
      },
    );
  };

  /**
   * Fetch orchestration for the bootstrap entry: returns the replica's sync
   * flags, never the data. Read `isUserStateInit` / `user` / `settings` from
   * the store — the projection writes them.
   */
  useInitUserState = (
    isLogin: boolean | undefined,
    serverConfig: GlobalServerConfig,
    options?: {
      onError?: (error: any) => void;
      onSuccess?: (data: UserInitializationState) => void;
    },
  ): ReplicaSyncResult => {
    this.#serverConfig = serverConfig;

    return this.#ensureUserState().useSync(USER_STATE_PARAMS, {
      enabled: !!isLogin || isDesktop,
      // One-shot bootstrap, like the `useOnlyFetchOnceSWR` it replaced: focus or
      // reconnect must not re-run the display snapshot, settings auto-detection
      // and analytics identify below. Explicit refreshes go through
      // `refreshUserState`.
      refreshWhenOffline: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      onError: (error, { isActive }) => {
        // The replica forwards a failed bootstrap even after an identity /
        // workspace switch, so its captured scope can still clean up. A failed
        // request invalidates nothing persisted (desktop), so there is nothing
        // of the previous identity to purge — and `isActive: false` means the
        // failure belongs to that previous identity, which must not paint the
        // current one's error state (`isUserStateInitError`) over its loading
        // state.
        if (!isActive) return;
        // Record the init failure so gated tabs (Advanced / ServiceModel) can
        // render error + Retry instead of a permanent skeleton.
        this.#set({ isUserStateInitError: error }, false, n('initUserState/error'));
        options?.onError?.(error);
      },
      onSuccess: (data) => {
        options?.onSuccess?.(data);

        if (data) {
          writeUserDisplaySnapshot(
            data.userId,
            {
              avatar: data.avatar ?? '',
              bio: data.bio ?? undefined,
              email: data.email,
              firstName: data.firstName,
              fullName: data.fullName,
              interests: data.interests,
              lastName: data.lastName,
              preference: this.#get().preference,
              settings: data.settings,
              username: data.username,
            },
            { replace: true },
          );

          const autoDetectedGeneralConfig: Partial<UserGeneralConfig> = {};
          const currentGeneralSettings = data.settings?.general;

          // Auto-detect and sync browser timezone on first load
          if (!currentGeneralSettings?.timezone && typeof Intl !== 'undefined') {
            const detectedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (detectedTimezone) autoDetectedGeneralConfig.timezone = detectedTimezone;
          }

          if (Object.keys(autoDetectedGeneralConfig).length > 0) {
            this.#get()
              .updateGeneralConfig(autoDetectedGeneralConfig)
              .catch(() => {});
          }

          analyticsClient.identify(data.userId || '', {
            email: data.email,
            firstName: data.firstName,
            lastName: data.lastName,
            username: data.username,
          });
        }
      },
    });
  };
}

export type CommonAction = Pick<CommonActionImpl, keyof CommonActionImpl>;
