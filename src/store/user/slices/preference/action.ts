import { applyFavoriteModel, type FavoriteModel } from '@lobechat/types';

import { userService } from '@/services/user';
import { type StoreSetter } from '@/store/types';
import { type UserStore } from '@/store/user';
import { type UserGuide, type UserLab, type UserPreference } from '@/types/user';
import { merge } from '@/utils/merge';
import { setNamespace } from '@/utils/storeDebug';

import { writeUserDisplaySnapshot } from '../../displaySnapshot';

const n = setNamespace('preference');

type Setter = StoreSetter<UserStore>;
export const createPreferenceSlice = (set: Setter, get: () => UserStore, _api?: unknown) =>
  new PreferenceActionImpl(set, get, _api);

export class PreferenceActionImpl {
  readonly #get: () => UserStore;
  readonly #set: Setter;
  /** The favorites list as the server last stored it, while star writes are pending. */
  #confirmedFavoriteModels: FavoriteModel[] = [];
  /** Star toggles not yet settled by the server, in click order. */
  #pendingFavoriteToggles: { favorite: boolean; item: FavoriteModel }[] = [];
  /**
   * Tail of the star writes in flight. Each write waits for the previous one: two requests sent at
   * once can take the server's row lock in either order, so a quick star-then-unstar could leave
   * the star stored.
   */
  #favoriteModelQueue: Promise<unknown> = Promise.resolve();

  constructor(set: Setter, get: () => UserStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  /**
   * Star or unstar a model of the model switch panel. The star shows at once; the writes reach the
   * server one at a time in click order. The shown list is always the last list the server
   * confirmed with the still-pending toggles applied on top, so a failed write drops only its own
   * toggle, even when several queued writes fail. A failed write rethrows for the caller to report.
   */
  setFavoriteModel = async (item: FavoriteModel, favorite: boolean): Promise<void> => {
    if (this.#pendingFavoriteToggles.length === 0)
      this.#confirmedFavoriteModels = this.#get().preference.favoriteModels ?? [];
    const toggle = { favorite, item };
    this.#pendingFavoriteToggles.push(toggle);

    const showFavorites = () =>
      this.#set(
        {
          preference: {
            ...this.#get().preference,
            favoriteModels: this.#pendingFavoriteToggles.reduce(
              (list, pending) => applyFavoriteModel(list, pending.item, pending.favorite),
              this.#confirmedFavoriteModels,
            ),
          },
        },
        false,
        n('setFavoriteModel'),
      );
    showFavorites();

    const request = this.#favoriteModelQueue.then(() =>
      userService.setFavoriteModel(item, favorite),
    );
    // A failed write must not stall the ones queued behind it.
    this.#favoriteModelQueue = request.catch(() => undefined);
    try {
      this.#confirmedFavoriteModels = await request;
    } finally {
      this.#pendingFavoriteToggles.splice(this.#pendingFavoriteToggles.indexOf(toggle), 1);
      showFavorites();
    }
  };

  updateGuideState = async (guide: Partial<UserGuide>, action?: any): Promise<void> => {
    const { updatePreference } = this.#get();
    const nextGuide = merge(this.#get().preference.guide, guide);
    await updatePreference({ guide: nextGuide }, action);
  };

  updateLab = async (lab: Partial<UserLab>, action?: any): Promise<void> => {
    const { updatePreference } = this.#get();
    const nextLab = merge(this.#get().preference.lab, lab);
    await updatePreference({ lab: nextLab }, action || n('updateLab'));
  };

  updatePreference = async (preference: Partial<UserPreference>, action?: any): Promise<void> => {
    const previous = this.#get().preference;
    const nextPreference = merge(previous, preference);
    const userId = this.#get().user?.id;

    this.#set({ preference: nextPreference }, false, action || n('updatePreference'));

    try {
      await userService.updatePreference(nextPreference);
    } catch (error) {
      // Leave a newer edit or a different account untouched.
      const current = this.#get();
      if (current.preference === nextPreference && current.user?.id === userId)
        this.#set({ preference: previous }, false, n('rollbackPreference'));
      throw error;
    }

    writeUserDisplaySnapshot(userId, {
      preference: nextPreference,
    });
  };
}

export type PreferenceAction = Pick<PreferenceActionImpl, keyof PreferenceActionImpl>;
