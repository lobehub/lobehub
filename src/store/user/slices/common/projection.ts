import { isDesktop } from '@lobechat/const';
import type { UserInitializationState } from '@lobechat/types';

import { defineReplica, identityOnlyScope } from '@/libs/replica';

import { sanitizeSettings } from '../../displaySnapshot';

/** The bootstrap payload is one entry per identity. */
export const USER_STATE_KEY = 'current';

/**
 * The user bootstrap payload (`userService.getUserState()`), one entry per
 * identity (`${userId}:*`). The payload is the user's own (profile, settings,
 * plan, onboarding), so entering a workspace keeps it: re-gating on a fresh
 * fetch there held the whole app shell behind a second `getUserState()` on
 * every `/{slug}` load. The workspace-scoped sync key still refreshes it in the
 * background on a switch.
 *
 * Desktop persists it to `localStorage`, so a launch opens the app from the last
 * confirmed payload while the request runs, instead of holding the shell for a
 * round trip to a remote server. The persisted copy may be stale (entitlement,
 * onboarding) until that response replaces it, and drops the credential
 * sections of `settings` (see {@link toPersistedUserState}). The web stays
 * memory-only: its server renders the payload into the page.
 *
 * Built through a factory instead of at module scope: this resource is owned by
 * the user store, and `@/libs/replica` pulls in `@/libs/swr/useCacheScope`,
 * which reads that same store. The store is constructed while that cycle is
 * still initializing, so calling `defineReplica` here at module scope would read
 * it before it is assigned. Create it on first use instead
 * (`CommonActionImpl.#ensureUserState`).
 */
export const createUserStateResource = () =>
  defineReplica<Record<string, never>, UserInitializationState>({
    key: () => USER_STATE_KEY,
    name: 'userState',
    scope: identityOnlyScope,
    storage: isDesktop ? 'localStorage' : 'memory',
    version: 1,
  });

/**
 * What a persisted payload keeps: everything but the credential sections of
 * `settings` (`keyVaults`, `market`), which stay network-only until the
 * response lands.
 */
export const toPersistedUserState = (data: UserInitializationState): UserInitializationState => ({
  ...data,
  settings: sanitizeSettings(data.settings) ?? {},
});
