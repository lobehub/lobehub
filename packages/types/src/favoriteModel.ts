/**
 * A model the user starred in the model switch panel, listed under its Favorites tab.
 *
 * Keyed by provider as well as model: the same model served by two providers (LobeHub and the
 * user's own Anthropic key) is two choices with different billing, so each is starred on its own.
 */
export interface FavoriteModel {
  model: string;
  provider: string;
}

/**
 * Upper bound of the stored list. Far beyond what a user stars by hand; it only keeps a buggy or
 * hostile client from growing the preference row without limit.
 */
export const FAVORITE_MODELS_LIMIT = 200;

const isSameFavorite = (a: FavoriteModel, b: FavoriteModel): boolean =>
  a.model === b.model && a.provider === b.provider;

/**
 * The list after starring or unstarring `item`: added to the front when starred (newest first, so
 * the cap evicts the oldest star), dropped when not, capped at {@link FAVORITE_MODELS_LIMIT}.
 */
export const applyFavoriteModel = (
  current: readonly FavoriteModel[] | undefined,
  item: FavoriteModel,
  favorite: boolean,
): FavoriteModel[] => {
  const rest = (current ?? []).filter((entry) => !isSameFavorite(entry, item));
  const next = favorite ? [{ model: item.model, provider: item.provider }, ...rest] : rest;
  return next.slice(0, FAVORITE_MODELS_LIMIT);
};
