import { modelMappings } from '@lobehub/icons';
import dayjs from 'dayjs';
import { useMemo } from 'react';

import { type EnabledProviderWithModels } from '@/types/aiProvider';
import { isNewReleaseDate } from '@/utils/time';

import { FEATURED_CATEGORY_ID, OTHER_CATEGORY_ID } from '../const';
import {
  type FeaturedModel,
  type ListItem,
  type ModelCategory,
  type ModelWithProviders,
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

interface ModelSeries {
  /** Stable key of the series; models without a matching icon share {@link OTHER_CATEGORY_ID}. */
  id: string;
  name: string;
}

const OTHER_SERIES: ModelSeries = { id: OTHER_CATEGORY_ID, name: '' };

/**
 * Resolves the vendor series a model belongs to with the same keyword table `ModelIcon` uses, so
 * "same series" always means "same row icon" to the user, and each rail category shows the icon
 * its rows show.
 */
export const getModelSeries = (modelId: string): ModelSeries => {
  const id = modelId.toLowerCase();
  const mapping = modelMappings.find((item) =>
    item.keywords.some((keyword) => new RegExp(keyword, 'i').test(id)),
  );
  if (!mapping) return OTHER_SERIES;

  // Every `@lobehub/icons` brand icon carries its brand `title` (e.g. `Gemini`, `OpenAI`).
  const title = (mapping.Icon as { title?: string }).title || mapping.keywords[0];

  return { id: `series:${title}`, name: title };
};

/**
 * Pins at most {@link MAX_PINNED_NEW_MODELS} new models to the top and keeps the remaining items
 * in catalog order. Returns the pinned models too, so the featured category can list them.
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
): { pinned: T[]; sorted: T[] } => {
  const releasedAtOf = (item: T) => dayjs(getModel(item).releasedAt).valueOf();

  const pinnedSet = new Set(
    items
      .filter((item) => !isLast?.(item) && isNewModel(getModel(item).releasedAt))
      .toSorted((a, b) => releasedAtOf(b) - releasedAtOf(a))
      .slice(0, MAX_PINNED_NEW_MODELS),
  );

  const seriesNewest = new Map<string, number>();
  for (const item of pinnedSet) {
    const series = getModelSeries(getModel(item).id).id;
    seriesNewest.set(series, Math.max(seriesNewest.get(series) ?? 0, releasedAtOf(item)));
  }
  // Same-newness series fall back to catalog order via stable sort.
  const pinned = items
    .filter((item) => pinnedSet.has(item))
    .toSorted(
      (a, b) =>
        seriesNewest.get(getModelSeries(getModel(b).id).id)! -
        seriesNewest.get(getModelSeries(getModel(a).id).id)!,
    );

  const rest = items.filter((item) => !pinnedSet.has(item));

  return {
    pinned,
    sorted: [
      ...pinned,
      ...(isLast ? rest.toSorted((a, b) => Number(isLast(a)) - Number(isLast(b))) : rest),
    ],
  };
};

export interface BuildListItemsOptions {
  /** The current model, whose category opens when the caller has not picked one. */
  activeModel?: { model?: string; provider?: string };
  /** Rail category the caller picked. Ignored while searching, which spans every category. */
  category?: string;
  /** Models listed first in the featured category and left out of their vendor category. */
  featuredModels?: FeaturedModel[];
  searchKeyword?: string;
  sortModelLast?: (modelId: string, providerId: string) => boolean;
}

export interface ModelListView {
  /** The category whose models `items` lists; `undefined` while searching. */
  activeCategory?: string;
  categories: ModelCategory[];
  items: ListItem[];
}

const toListItem = (data: ModelWithProviders): ListItem => ({
  data,
  type: data.providers.length === 1 ? 'model-item-single' : 'model-item-multiple',
});

export const buildListItems = (
  sourceList: EnabledProviderWithModels[],
  {
    activeModel,
    category,
    featuredModels = [],
    searchKeyword = '',
    sortModelLast,
  }: BuildListItemsOptions = {},
): ModelListView => {
  if (sourceList.length === 0) {
    return { categories: [], items: [{ type: 'no-provider' }] };
  }

  const keyword = searchKeyword.toLowerCase().trim();
  const matchesSearch = (text: string): boolean => !keyword || text.toLowerCase().includes(keyword);

  const isFeatured = (modelId: string, providerId: string) =>
    featuredModels.some((item) => item.modelId === modelId && item.providerId === providerId);
  const featuredItems = featuredModels.flatMap((featured) => {
    const provider = sourceList.find((item) => item.id === featured.providerId);
    const model = provider?.children.find((item) => item.id === featured.modelId);
    if (!provider || !model) return [];

    return [{ badge: featured.badge, model, provider, type: 'featured-model-item' as const }];
  });

  // lobehub first, then others
  const sortedProviders = sourceList.toSorted(
    (a, b) => Number(b.id === 'lobehub') - Number(a.id === 'lobehub'),
  );

  // One row per model; a model several providers serve lists those providers in its row.
  const modelMap = new Map<string, ModelWithProviders>();
  for (const providerItem of sortedProviders) {
    for (const modelItem of providerItem.children) {
      if (isFeatured(modelItem.id, providerItem.id)) continue;

      const displayName = modelItem.displayName || modelItem.id;
      const entry = modelMap.get(displayName) ?? { displayName, model: modelItem, providers: [] };
      modelMap.set(displayName, entry);
      entry.providers.push({
        id: providerItem.id,
        logo: providerItem.logo,
        name: providerItem.name,
        source: providerItem.source,
      });
    }
  }
  const catalogModels = [...modelMap.values()];

  const { pinned, sorted } = sortWithPinnedNewModels(
    catalogModels,
    (item) => item.model,
    sortModelLast &&
      ((item) => item.providers.every((provider) => sortModelLast(item.model.id, provider.id))),
  );

  // Rail categories: featured first, then vendor series in catalog order, unknown models last.
  const seriesOf = new Map(catalogModels.map((item) => [item, getModelSeries(item.model.id)]));
  const seriesCategories = new Map<string, ModelCategory>();
  let hasOther = false;
  for (const item of catalogModels) {
    const series = seriesOf.get(item)!;
    if (series.id === OTHER_CATEGORY_ID) hasOther = true;
    else if (!seriesCategories.has(series.id))
      seriesCategories.set(series.id, {
        iconModelId: item.model.id,
        id: series.id,
        name: series.name,
      });
  }
  const categories: ModelCategory[] = [
    ...(featuredItems.length > 0 || pinned.length > 0 ? [{ id: FEATURED_CATEGORY_ID }] : []),
    ...seriesCategories.values(),
    ...(hasOther ? [{ id: OTHER_CATEGORY_ID }] : []),
  ];

  if (keyword) {
    return {
      categories,
      items: [
        ...featuredItems.filter(
          ({ model, provider }) =>
            matchesSearch(model.displayName || model.id) || matchesSearch(provider.name),
        ),
        // A provider-name match keeps only the matching providers in the row: a row selects its
        // first provider on click, so searching "Copilot" must not leave OpenAI as that default.
        ...sorted.flatMap((item) => {
          if (matchesSearch(item.displayName)) return [toListItem(item)];

          const providers = item.providers.filter((provider) => matchesSearch(provider.name));
          return providers.length > 0 ? [toListItem({ ...item, providers })] : [];
        }),
      ],
    };
  }

  const resolveActiveCategory = (): string | undefined => {
    const has = (id: string) => categories.some((item) => item.id === id);
    if (category && has(category)) return category;

    if (activeModel?.model) {
      const { model, provider } = activeModel;
      if (provider && isFeatured(model, provider) && has(FEATURED_CATEGORY_ID))
        return FEATURED_CATEGORY_ID;

      const activeEntry = catalogModels.find(
        (item) =>
          item.model.id === model &&
          (!provider || item.providers.some((candidate) => candidate.id === provider)),
      );
      if (activeEntry) return seriesOf.get(activeEntry)!.id;
    }

    return categories[0]?.id;
  };
  const activeCategory = resolveActiveCategory();

  return {
    activeCategory,
    categories,
    items:
      activeCategory === FEATURED_CATEGORY_ID
        ? [...featuredItems, ...pinned.map(toListItem)]
        : sorted.filter((item) => seriesOf.get(item)!.id === activeCategory).map(toListItem),
  };
};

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
  { activeModel, category, featuredModels, searchKeyword, sortModelLast }: BuildListItemsOptions,
): ModelListView => {
  const activeModelId = activeModel?.model;
  const activeProviderId = activeModel?.provider;

  return useMemo(
    () =>
      buildListItems(enabledList, {
        activeModel: { model: activeModelId, provider: activeProviderId },
        category,
        featuredModels,
        searchKeyword,
        sortModelLast,
      }),
    [
      activeModelId,
      activeProviderId,
      category,
      enabledList,
      featuredModels,
      searchKeyword,
      sortModelLast,
    ],
  );
};
