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
 * Pins at most {@link MAX_PINNED_NEW_MODELS} new models to the top and keeps the remaining items
 * in catalog order.
 *
 * The pinned models are chosen newest-first, so a busy week keeps today's launch over one from
 * days earlier. They are then grouped by vendor series: series are ordered by their newest model,
 * and models within a series keep catalog order to match the list below. Ordering purely by
 * release date would scatter one vendor's launches across the pinned zone (e.g. Claude Haiku 5.5
 * first and Claude Sonnet 5.5 fourth); ordering purely by `displayOrder` would let whichever
 * vendor sits earliest in the catalog outrank a newer launch.
 *
 * Items flagged by `isLast` sink below everything else and are never pinned.
 */
const sortWithPinnedNewModels = <T>(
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
  const pinned = items
    .filter((item) => pinnedSet.has(item))
    .toSorted(
      (a, b) =>
        seriesNewest.get(getModelSeries(getModel(b).id))! -
        seriesNewest.get(getModelSeries(getModel(a).id))!,
    );

  const rest = items.filter((item) => !pinnedSet.has(item));

  return [
    ...pinned,
    ...(isLast ? rest.toSorted((a, b) => Number(isLast(a)) - Number(isLast(b))) : rest),
  ];
};

type SortModelLast = (modelId: string, providerId: string) => boolean;

interface ProviderCatalogOptions {
  /** Models listed first in their provider's list, ahead of the pinned new models. */
  featuredModels?: FeaturedModel[];
  sortModelLast?: SortModelLast;
}

interface ListViewOptions {
  /** Provider of the current model, which opens when the caller has not picked one. */
  currentProvider?: string;
  /** Rail provider the caller picked. Ignored while searching, which spans every provider. */
  provider?: string;
  searchKeyword?: string;
}

export type BuildListItemsOptions = ProviderCatalogOptions & ListViewOptions;

export interface ModelListView {
  /** The provider whose models `items` lists; `undefined` while searching. */
  activeProvider?: string;
  items: ListItem[];
  /** Rail entries: every provider with at least one listed model, lobehub first. */
  providers: ProviderSummary[];
}

type FeaturedListItem = Extract<ListItem, { type: 'featured-model-item' }>;

/**
 * Everything the list needs that does not depend on the search keyword or the picked provider.
 * Built once per catalog, so typing and switching providers only filter or look it up.
 */
export interface ProviderCatalog {
  featuredItems: FeaturedListItem[];
  isFeatured: (modelId: string, providerId: string) => boolean;
  /** Each rail provider's list, keyed by provider id. */
  lists: Map<string, ListItem[]>;
  /** Rail entries: every provider with at least one listed model, lobehub first. */
  providers: ProviderSummary[];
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
  { featuredModels = [], sortModelLast }: ProviderCatalogOptions = {},
): ProviderCatalog | undefined => {
  // The enabled lists already drop providers without models of the list's type; a host passing
  // its own list may not, and a rail of empty providers would leave a blank panel.
  if (!sourceList.some((provider) => provider.children.length > 0)) return;

  const isFeatured = (modelId: string, providerId: string) =>
    featuredModels.some((item) => item.modelId === modelId && item.providerId === providerId);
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
    const models = sortWithPinnedNewModels(
      providerItem.children.filter((model) => !isFeatured(model.id, providerItem.id)),
      (model) => model,
      sortModelLast && ((model) => sortModelLast(model.id, providerItem.id)),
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

  return { featuredItems, isFeatured, lists, providers, sortModelLast, sortedProviders };
};

export const buildListView = (
  catalog: ProviderCatalog | undefined,
  { currentProvider, provider: pickedProvider, searchKeyword = '' }: ListViewOptions = {},
): ModelListView => {
  if (!catalog) return { items: [{ type: 'no-provider' }], providers: [] };

  const { featuredItems, isFeatured, lists, providers, sortModelLast, sortedProviders } = catalog;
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
    const sorted = sortWithPinnedNewModels(
      [...modelMap.values()],
      (item) => item.model,
      sortModelLast &&
        ((item) => item.providers.every((provider) => sortModelLast(item.model.id, provider.id))),
    );

    return {
      items: [
        ...featuredItems.filter(
          ({ model, provider }) =>
            matchesSearch(model.displayName || model.id) || matchesSearch(provider.name),
        ),
        ...sorted.map(toListItem),
      ],
      providers,
    };
  }

  const activeProvider =
    [pickedProvider, currentProvider].find((id): id is string => !!id && lists.has(id)) ??
    providers[0]?.id;

  return {
    activeProvider,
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
  const { currentProvider, featuredModels, provider, searchKeyword, sortModelLast } = options;

  // Sorting every provider's models is the expensive part; keep it out of the per-keystroke memo.
  const catalog = useMemo(
    () => buildProviderCatalog(enabledList, { featuredModels, sortModelLast }),
    [enabledList, featuredModels, sortModelLast],
  );

  return useMemo(
    () => buildListView(catalog, { currentProvider, provider, searchKeyword }),
    [catalog, currentProvider, provider, searchKeyword],
  );
};
