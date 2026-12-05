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
  /** Bumped by every star toggle, so only the newest write's response lands in the store. */
  #favoriteModelWrites = 0;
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
   * server one at a time in click order, and the stored list then replaces the local one unless a
   * newer toggle is already on its way, whose response supersedes this one. A failed write takes
   * the star back and rethrows for the caller to report.
   */
  setFavoriteModel = async (item: FavoriteModel, favorite: boolean): Promise<void> => {
    const write = ++this.#favoriteModelWrites;
    const setFavorites = (favoriteModels: FavoriteModel[]) =>
      this.#set(
        { preference: { ...this.#get().preference, favoriteModels } },
        false,
        n('setFavoriteModel'),
      );

    setFavorites(applyFavoriteModel(this.#get().preference.favoriteModels, item, favorite));

    try {
      const request = this.#favoriteModelQueue.then(() =>
        userService.setFavoriteModel(item, favorite),
      );
      // A failed write must not stall the ones queued behind it.
      this.#favoriteModelQueue = request.catch(() => undefined);
      const stored = await request;
      if (write === this.#favoriteModelWrites) setFavorites(stored);
    } catch (error) {
      if (write === this.#favoriteModelWrites) {
        setFavorites(applyFavoriteModel(this.#get().preference.favoriteModels, item, !favorite));
      }
      throw error;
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
    const nextPreference = merge(this.#get().preference, preference);
    const userId = this.#get().user?.id;

    this.#set({ preference: nextPreference }, false, action || n('updatePreference'));

    await userService.updatePreference(nextPreference);

    writeUserDisplaySnapshot(userId, {
      preference: nextPreference,
    });
  };
}

export type PreferenceAction = Pick<PreferenceActionImpl, keyof PreferenceActionImpl>;
