import { type FavoriteModel, favoriteModelKey } from '@lobechat/types';
import { modelMappings } from '@lobehub/icons';
import dayjs from 'dayjs';
import { useMemo } from 'react';

import { type EnabledProviderWithModels } from '@/types/aiProvider';
import { isNewReleaseDate } from '@/utils/time';

import {
  type FeaturedModel,
  type ListItem,
  type ModelWithProviders,
  type ProviderSummary,
} from '../types';

/**
 * Shares the exact rule behind `NewModelBadge`. Every renderer of this list must keep the badge
 * on — otherwise pinned models jump ahead with no visible explanation.
 */
const isNewModel = (releasedAt?: string): boolean => !!releasedAt && isNewReleaseDate(releasedAt);

/**
 * Caps how many new models jump ahead of the catalog order. A busy launch week can badge many
 * models at once; pinning all of them would push every established model out of the first screen.
 * New models beyond the cap keep their badge but stay in their catalog position.
 */
export const MAX_PINNED_NEW_MODELS = 4;

/**
 * Resolves the vendor series a model belongs to with the same keyword table `ModelIcon` uses, so
 * "same series" always means "same row icon" to the user. Models without a matching icon form a
 * series of their own.
 */
const getModelSeries = (modelId: string): unknown => {
  const id = modelId.toLowerCase();
  const mapping = modelMappings.find((item) =>
    item.keywords.some((keyword) => new RegExp(keyword, 'i').test(id)),
  );

  return mapping?.Icon ?? modelId;
};

/**
 * Picks at most {@link MAX_PINNED_NEW_MODELS} new models to list ahead of the rest.
 *
 * The pinned models are chosen newest-first, so a busy week keeps today's launch over one from
 * days earlier. They are then grouped by vendor series: series are ordered by their newest model,
 * and models within a series keep catalog order to match the list below. Ordering purely by
 * release date would scatter one vendor's launches across the pinned zone (e.g. Claude Haiku 5.5
 * first and Claude Sonnet 5.5 fourth); ordering purely by `displayOrder` would let whichever
 * vendor sits earliest in the catalog outrank a newer launch.
 *
 * Items flagged by `isLast` are never pinned.
 */
const pickPinnedNewModels = <T>(
  items: T[],
  getModel: (item: T) => { id: string; releasedAt?: string },
  isLast?: (item: T) => boolean,
): T[] => {
  const releasedAtOf = (item: T) => dayjs(getModel(item).releasedAt).valueOf();

  const pinnedSet = new Set(
    items
      .filter((item) => !isLast?.(item) && isNewModel(getModel(item).releasedAt))
      .toSorted((a, b) => releasedAtOf(b) - releasedAtOf(a))
      .slice(0, MAX_PINNED_NEW_MODELS),
  );

  const seriesNewest = new Map<unknown, number>();
  for (const item of pinnedSet) {
    const series = getModelSeries(getModel(item).id);
    seriesNewest.set(series, Math.max(seriesNewest.get(series) ?? 0, releasedAtOf(item)));
  }
  // Same-newness series fall back to catalog order via stable sort.
  return items
    .filter((item) => pinnedSet.has(item))
    .toSorted(
      (a, b) =>
        seriesNewest.get(getModelSeries(getModel(b).id))! -
        seriesNewest.get(getModelSeries(getModel(a).id))!,
    );
};

/**
 * Orders a list: pinned new models first, then starred models, then the rest in catalog order,
 * with `isLast` items at the bottom even when starred. New models stay above stars so a launch
 * still reaches the top of a list the user has starred models in.
 */
const sortModels = <T>(
  items: T[],
  getModel: (item: T) => { id: string; releasedAt?: string },
  { isLast, isStarred }: { isLast?: (item: T) => boolean; isStarred?: (item: T) => boolean } = {},
): T[] => {
  const pinned = pickPinnedNewModels(items, getModel, isLast);
  const pinnedSet = new Set(pinned);
  const rank = (item: T) => (isLast?.(item) ? 2 : isStarred?.(item) ? 0 : 1);

  return [
    ...pinned,
    ...items.filter((item) => !pinnedSet.has(item)).toSorted((a, b) => rank(a) - rank(b)),
  ];
};

/**
 * Rail tab listing the starred models of every provider, below the featured and new models it
 * recommends. Not a valid provider id (provider ids are kebab-case), so it never collides with a
 * custom provider.
 */
export const FAVORITES_TAB = '__favorites__';

type SortModelLast = (modelId: string, providerId: string) => boolean;

interface ProviderCatalogOptions {
  /**
   * Models the user starred. Set to offer the Favorites tab and star order; `undefined` (the
   * generation lists) leaves both out.
   */
  favoriteModels?: FavoriteModel[];
  /**
   * Models listed first in their provider's list, ahead of the pinned new models, and at the top of
   * the Favorites tab.
   */
  featuredModels?: FeaturedModel[];
  sortModelLast?: SortModelLast;
}

interface ListViewOptions {
  /**
   * Provider of the current model, which opens when the caller has not picked one and no starred
   * model is listed.
   */
  currentProvider?: string;
  /**
   * Rail tab the caller picked: a provider id or {@link FAVORITES_TAB}. Ignored while searching,
   * which spans every provider.
   */
  provider?: string;
  searchKeyword?: string;
}

export type BuildListItemsOptions = ProviderCatalogOptions & ListViewOptions;

export interface ModelListView {
  /**
   * The rail tab whose models `items` lists, a provider id or {@link FAVORITES_TAB};
   * `undefined` while searching.
   */
  activeProvider?: string;
  /** In the Favorites tab, whether the user has no star listed, for the empty-state hint. */
  favoritesEmpty?: boolean;
  /** Whether the rail offers the Favorites tab. */
  hasFavoritesTab: boolean;
  items: ListItem[];
  /** Rail entries: every provider with at least one listed model, lobehub first. */
  providers: ProviderSummary[];
  /**
   * In the Favorites tab, how many leading `items` are recommendations rather than stars; the
   * list separates the two groups.
   */
  recommendedCount?: number;
}

type FeaturedListItem = Extract<ListItem, { type: 'featured-model-item' }>;

/**
 * Everything the list needs that does not depend on the search keyword or the picked provider.
 * Built once per catalog, so typing and switching providers only filter or look it up.
 */
export interface ProviderCatalog {
  /**
   * Starred models other than featured ones, in rail order, then each provider's list order;
   * `undefined` without the tab.
   */
  favoriteItems?: ListItem[];
  featuredItems: FeaturedListItem[];
  /**
   * Whether any listed model is starred, a featured one included: a starred featured row sits among
   * the recommendations, so `favoriteItems` alone would miss it.
   */
  hasStars: boolean;
  isFavorite: (modelId: string, providerId: string) => boolean;
  isFeatured: (modelId: string, providerId: string) => boolean;
  /** Each rail provider's list, keyed by provider id. */
  lists: Map<string, ListItem[]>;
  /** Rail entries: every provider with at least one listed model, lobehub first. */
  providers: ProviderSummary[];
  /**
   * Rows the Favorites tab lists above the stars: featured models, then new unstarred ones;
   * `undefined` without the tab.
   */
  recommendedItems?: ListItem[];
  /** Every provider: lobehub first, then the user's provider order. */
  sortedProviders: EnabledProviderWithModels[];
  sortModelLast?: SortModelLast;
}

const toListItem = (data: ModelWithProviders): ListItem => ({
  data,
  type: data.providers.length === 1 ? 'model-item-single' : 'model-item-multiple',
});

const toProviderSummary = ({
  id,
  logo,
  name,
  source,
}: EnabledProviderWithModels): ProviderSummary => ({ id, logo, name, source });

/** Returns `undefined` when no provider has a model to list. */
export const buildProviderCatalog = (
  sourceList: EnabledProviderWithModels[],
  { favoriteModels, featuredModels = [], sortModelLast }: ProviderCatalogOptions = {},
): ProviderCatalog | undefined => {
  // The enabled lists already drop providers without models of the list's type; a host passing
  // its own list may not, and a rail of empty providers would leave a blank panel.
  if (!sourceList.some((provider) => provider.children.length > 0)) return;

  const isFeatured = (modelId: string, providerId: string) =>
    featuredModels.some((item) => item.modelId === modelId && item.providerId === providerId);
  const favoriteKeys = new Set(
    favoriteModels?.map((item) => favoriteModelKey(item.provider, item.model)),
  );
  const isFavorite = (modelId: string, providerId: string) =>
    favoriteKeys.has(favoriteModelKey(providerId, modelId));
  const featuredItems = featuredModels.flatMap((featured): FeaturedListItem[] => {
    const provider = sourceList.find((item) => item.id === featured.providerId);
    const model = provider?.children.find((item) => item.id === featured.modelId);
    if (!provider || !model) return [];

    return [{ badge: featured.badge, model, provider, type: 'featured-model-item' }];
  });

  // lobehub first, then the user's provider order
  const sortedProviders = sourceList.toSorted(
    (a, b) => Number(b.id === 'lobehub') - Number(a.id === 'lobehub'),
  );

  const listOf = (providerItem: EnabledProviderWithModels): ListItem[] => {
    const summary = toProviderSummary(providerItem);
    const isLast =
      sortModelLast && ((model: { id: string }) => sortModelLast(model.id, providerItem.id));
    const models = sortModels(
      providerItem.children.filter((model) => !isFeatured(model.id, providerItem.id)),
      (model) => model,
      { isLast, isStarred: (model) => isFavorite(model.id, providerItem.id) },
    );

    return [
      ...featuredItems.filter((item) => item.provider.id === providerItem.id),
      ...models.map((model) =>
        toListItem({ displayName: model.displayName || model.id, model, providers: [summary] }),
      ),
    ];
  };
  // A provider whose models are all hidden has nothing to switch to, so the rail skips it.
  const lists = new Map(
    sortedProviders.flatMap((providerItem) => {
      const items = listOf(providerItem);
      return items.length > 0 ? [[providerItem.id, items] as const] : [];
    }),
  );
  const providers = sortedProviders
    .filter((providerItem) => lists.has(providerItem.id))
    .map(toProviderSummary);

  // Featured rows head the Favorites tab, so a starred one is not listed again among the stars.
  const favoriteItems =
    favoriteModels &&
    providers.flatMap(({ id }) =>
      (lists.get(id) ?? []).filter((item) => {
        if (item.type === 'featured-model-item') return false;
        const { model, provider } = getItemModel(item);
        return isFavorite(model, provider);
      }),
    );

  return {
    favoriteItems,
    featuredItems,
    recommendedItems: favoriteItems && [
      ...featuredItems,
      ...pickNewForFavoritesTab(providers, lists, favoriteItems, sortModelLast),
    ],
    hasStars:
      !!favoriteItems?.length ||
      featuredItems.some(({ model, provider }) => isFavorite(model.id, provider.id)),
    isFavorite,
    isFeatured,
    lists,
    providers,
    sortModelLast,
    sortedProviders,
  };
};

/** Model and provider ids of a provider-list row, which always holds a single provider. */
const getItemModel = (item: ListItem): { model: string; provider: string } => {
  switch (item.type) {
    case 'featured-model-item': {
      return { model: item.model.id, provider: item.provider.id };
    }
    case 'model-item-single':
    case 'model-item-multiple': {
      return { model: item.data.model.id, provider: item.data.providers[0]?.id ?? '' };
    }
    case 'no-provider': {
      return { model: '', provider: '' };
    }
  }
};

/**
 * New models to recommend at the top of the Favorites tab, which the panel opens on once the user
 * stars a model: without them a launch would only reach users who browse a provider tab. Picks
 * the unstarred new models of every provider with the same cap and order as a provider list. A
 * model several providers serve is offered once, from the first in rail order, and not at all
 * when the user starred it from any provider.
 */
const pickNewForFavoritesTab = (
  providers: ProviderSummary[],
  lists: Map<string, ListItem[]>,
  favoriteItems: ListItem[],
  sortModelLast?: SortModelLast,
): ListItem[] => {
  const nameOf = (item: ListItem) =>
    item.type === 'model-item-single' || item.type === 'model-item-multiple'
      ? item.data.displayName
      : undefined;
  const seen = new Set(favoriteItems.map(nameOf));
  const candidates = providers.flatMap(({ id }) =>
    (lists.get(id) ?? []).flatMap((item) => {
      if (item.type !== 'model-item-single') return [];
      const name = item.data.displayName;
      if (seen.has(name) || !isNewModel(item.data.model.releasedAt)) return [];
      // A sunk copy is never pinned, so it must not claim the name from another provider's copy.
      if (sortModelLast?.(item.data.model.id, id)) return [];
      seen.add(name);
      return [item];
    }),
  );

  return pickPinnedNewModels(candidates, (item) => item.data.model);
};

export const buildListView = (
  catalog: ProviderCatalog | undefined,
  { currentProvider, provider: pickedProvider, searchKeyword = '' }: ListViewOptions = {},
): ModelListView => {
  if (!catalog) return { hasFavoritesTab: false, items: [{ type: 'no-provider' }], providers: [] };

  const {
    favoriteItems,
    featuredItems,
    isFavorite,
    hasStars,
    isFeatured,
    lists,
    providers,
    recommendedItems,
    sortModelLast,
    sortedProviders,
  } = catalog;
  const hasFavoritesTab = !!favoriteItems;
  const keyword = searchKeyword.toLowerCase().trim();
  const matchesSearch = (text: string): boolean => !keyword || text.toLowerCase().includes(keyword);

  if (keyword) {
    // One row per model; a model several providers serve lists those providers in its row.
    const modelMap = new Map<string, ModelWithProviders>();
    for (const providerItem of sortedProviders) {
      for (const modelItem of providerItem.children) {
        if (isFeatured(modelItem.id, providerItem.id)) continue;

        const displayName = modelItem.displayName || modelItem.id;
        // Filter provider/model pairs before merging: a row found by a provider name then holds
        // only that provider and its own model id (Bedrock's Claude id differs from Anthropic's).
        if (!matchesSearch(displayName) && !matchesSearch(providerItem.name)) continue;

        const entry = modelMap.get(displayName) ?? { displayName, model: modelItem, providers: [] };
        modelMap.set(displayName, entry);
        entry.providers.push(toProviderSummary(providerItem));
      }
    }
    const isLast =
      sortModelLast &&
      ((item: ModelWithProviders) =>
        item.providers.every((provider) => sortModelLast(item.model.id, provider.id)));
    const sorted = sortModels([...modelMap.values()], (item) => item.model, {
      isLast,
      // Same provider as the row's star: the one a click on a merged row picks.
      isStarred: (item) => !!item.providers[0] && isFavorite(item.model.id, item.providers[0].id),
    });

    return {
      items: [
        ...featuredItems.filter(
          ({ model, provider }) =>
            matchesSearch(model.displayName || model.id) || matchesSearch(provider.name),
        ),
        ...sorted.map(toListItem),
      ],
      hasFavoritesTab,
      providers,
    };
  }

  // A tab the user picked stays open even when its last star is taken back, so the row does not
  // jump away under the cursor; unpicked, the panel opens on the stars when any is listed.
  if (hasFavoritesTab && (pickedProvider === FAVORITES_TAB || (!pickedProvider && hasStars))) {
    const recommended = recommendedItems ?? [];
    return {
      activeProvider: FAVORITES_TAB,
      hasFavoritesTab,
      favoritesEmpty: !hasStars,
      items: [...recommended, ...favoriteItems],
      providers,
      recommendedCount: recommended.length,
    };
  }

  const activeProvider =
    [pickedProvider, currentProvider].find((id): id is string => !!id && lists.has(id)) ??
    providers[0]?.id;

  return {
    activeProvider,
    hasFavoritesTab,
    items: (activeProvider && lists.get(activeProvider)) || [],
    providers,
  };
};

/** One-shot form of {@link buildProviderCatalog} followed by {@link buildListView}. */
export const buildListItems = (
  sourceList: EnabledProviderWithModels[],
  options: BuildListItemsOptions = {},
): ModelListView => buildListView(buildProviderCatalog(sourceList, options), options);

/**
 * The guard's featured models describe chat models only. Any chat list applies them,
 * including one a host narrows (a shared agent's picker); a generation list (image, video,
 * music) keeps its models as given.
 */
export const resolveListGuardOptions = (
  isGenerationList: boolean,
  featuredModels: FeaturedModel[] | undefined,
): FeaturedModel[] | undefined => (isGenerationList ? undefined : featuredModels);

export const useBuildListItems = (
  enabledList: EnabledProviderWithModels[],
  options: BuildListItemsOptions,
): ModelListView => {
  const {
    currentProvider,
    favoriteModels,
    featuredModels,
    provider,
    searchKeyword,
    sortModelLast,
  } = options;

  // Sorting every provider's models is the expensive part; keep it out of the per-keystroke memo.
  const catalog = useMemo(
    () => buildProviderCatalog(enabledList, { favoriteModels, featuredModels, sortModelLast }),
    [enabledList, favoriteModels, featuredModels, sortModelLast],
  );

  return useMemo(
    () => buildListView(catalog, { currentProvider, provider, searchKeyword }),
    [catalog, currentProvider, provider, searchKeyword],
  );
};
