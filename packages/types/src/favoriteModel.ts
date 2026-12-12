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

/**
 * Set key of a starred model. Both ids may contain hyphens (custom provider ids do), so a joined
 * string such as `openai-gpt-4o` would match both `openai`/`gpt-4o` and `openai-gpt`/`4o`.
 */
export const favoriteModelKey = (provider: string, model: string): string =>
  JSON.stringify([provider, model]);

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
