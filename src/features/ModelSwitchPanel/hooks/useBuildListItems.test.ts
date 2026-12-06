import type { AiModelForSelect } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import type { EnabledProviderWithModels } from '@/types/aiProvider';

import {
  buildListItems,
  buildListView,
  buildProviderCatalog,
  FAVORITES_TAB,
  MAX_PINNED_NEW_MODELS,
  type ModelListView,
  resolveListGuardOptions,
} from './useBuildListItems';

const model = (id: string, displayName = id, releasedAt?: string) =>
  ({ abilities: {}, displayName, id, releasedAt }) satisfies AiModelForSelect;

/** `isNewReleaseDate` uses a 14-day window, so anchor fixtures relative to today. */
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

const provider = (id: string, children: AiModelForSelect[]): EnabledProviderWithModels => ({
  children,
  id,
  name: id,
  source: 'builtin',
});

const listedIds = ({ items }: ModelListView) =>
  items.flatMap((item) => {
    switch (item.type) {
      case 'featured-model-item': {
        return [item.model.id];
      }
      case 'model-item-single':
      case 'model-item-multiple': {
        return [item.data.model.id];
      }
      default: {
        return [];
      }
    }
  });

const providerIds = ({ providers }: ModelListView) => providers.map((item) => item.id);

describe('buildListItems providers', () => {
  const catalog = [
    provider('openai', [model('gpt-6-sol', 'GPT-6 Sol'), model('gpt-6-terra', 'GPT-6 Terra')]),
    provider('githubcopilot', [model('gpt-6-sol', 'GPT-6 Sol')]),
    provider('lobehub', [
      model('claude-sonnet-5', 'Claude Sonnet 5'),
      model('gpt-6-sol', 'GPT-6 Sol'),
    ]),
  ];

  it('lists one rail entry per provider, lobehub first, then the user order', () => {
    const view = buildListItems(catalog);

    expect(providerIds(view)).toEqual(['lobehub', 'openai', 'githubcopilot']);
    expect(view.providers[1]).toEqual({ id: 'openai', name: 'openai', source: 'builtin' });
  });

  it('opens on the provider of the current model', () => {
    const view = buildListItems(catalog, { currentProvider: 'githubcopilot' });

    expect(view.activeProvider).toBe('githubcopilot');
    expect(view.items).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          providers: [expect.objectContaining({ id: 'githubcopilot' })],
        }),
        type: 'model-item-single',
      }),
    ]);
  });

  it('opens on the first provider when the current one is not listed', () => {
    const view = buildListItems(catalog, { currentProvider: 'gone' });

    expect(view.activeProvider).toBe('lobehub');
    expect(listedIds(view)).toEqual(['claude-sonnet-5', 'gpt-6-sol']);
  });

  it('lists only the picked provider, and ignores a pick that no longer exists', () => {
    expect(
      listedIds(buildListItems(catalog, { currentProvider: 'lobehub', provider: 'openai' })),
    ).toEqual(['gpt-6-sol', 'gpt-6-terra']);
    expect(
      buildListItems(catalog, { currentProvider: 'githubcopilot', provider: 'gone' })
        .activeProvider,
    ).toBe('githubcopilot');
  });

  it('leaves a provider without listed models out of the rail', () => {
    const view = buildListItems([...catalog, provider('ollama', [])]);

    expect(providerIds(view)).not.toContain('ollama');
  });

  it('searches every provider at once, keeping the rail', () => {
    const view = buildListItems(catalog, { provider: 'openai', searchKeyword: 'sonnet' });

    expect(view.activeProvider).toBeUndefined();
    expect(providerIds(view)).toEqual(['lobehub', 'openai', 'githubcopilot']);
    expect(listedIds(view)).toEqual(['claude-sonnet-5']);
  });

  it('merges a searched model several providers serve into one row', () => {
    const view = buildListItems(catalog, { searchKeyword: 'sol' });

    expect(view.items).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          providers: [
            expect.objectContaining({ id: 'lobehub' }),
            expect.objectContaining({ id: 'openai' }),
            expect.objectContaining({ id: 'githubcopilot' }),
          ],
        }),
        type: 'model-item-multiple',
      }),
    ]);
  });

  it('keeps only the matching providers in a row found by provider name', () => {
    const view = buildListItems(catalog, { searchKeyword: 'copilot' });

    expect(view.items).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          providers: [expect.objectContaining({ id: 'githubcopilot' })],
        }),
        type: 'model-item-single',
      }),
    ]);
  });

  it("keeps the matching provider's own model id in a row found by provider name", () => {
    const view = buildListItems(
      [
        provider('anthropic', [model('claude-sonnet-4-5-20250929', 'Claude Sonnet 4.5')]),
        provider('bedrock', [
          model('global.anthropic.claude-sonnet-4-5-20250929-v1:0', 'Claude Sonnet 4.5'),
        ]),
      ],
      { searchKeyword: 'bedrock' },
    );

    expect(view.items).toEqual([
      {
        data: expect.objectContaining({
          model: expect.objectContaining({
            id: 'global.anthropic.claude-sonnet-4-5-20250929-v1:0',
          }),
          providers: [expect.objectContaining({ id: 'bedrock' })],
        }),
        type: 'model-item-single',
      },
    ]);
  });

  it('returns the empty-provider row and no rail without providers', () => {
    expect(buildListItems([])).toEqual({
      hasFavoritesTab: false,
      items: [{ type: 'no-provider' }],
      providers: [],
    });
  });

  it('returns the empty-provider row when no provider has a model', () => {
    expect(buildListItems([provider('openai', [])])).toEqual({
      hasFavoritesTab: false,
      items: [{ type: 'no-provider' }],
      providers: [],
    });
  });
});

describe('buildListItems ordering', () => {
  it('should stably move matching models after other models within a provider', () => {
    const view = buildListItems(
      [provider('lobehub', [model('pro-a'), model('normal-a'), model('pro-b'), model('normal-b')])],
      {
        sortModelLast: (modelId, providerId) =>
          providerId === 'lobehub' && modelId.startsWith('pro-'),
      },
    );

    expect(listedIds(view)).toEqual(['normal-a', 'normal-b', 'pro-a', 'pro-b']);
  });

  it('should judge a model as last per provider', () => {
    const catalog = [
      provider('lobehub', [model('mixed-pro', 'Mixed'), model('normal')]),
      provider('openai', [model('mixed-pro', 'Mixed'), model('other')]),
    ];
    const sortModelLast = (modelId: string, providerId: string) =>
      providerId === 'lobehub' && modelId.includes('pro');

    expect(listedIds(buildListItems(catalog, { sortModelLast }))).toEqual(['normal', 'mixed-pro']);
    expect(listedIds(buildListItems(catalog, { provider: 'openai', sortModelLast }))).toEqual([
      'mixed-pro',
      'other',
    ]);
  });

  it('should pin only the newest new models, grouped by vendor series', () => {
    expect(MAX_PINNED_NEW_MODELS).toBe(4);

    const view = buildListItems([
      provider('lobehub', [
        model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', daysAgo(200)),
        model('claude-sonnet-5.5', 'Claude Sonnet 5.5', daysAgo(6)),
        model('claude-sonnet-5', 'Claude Sonnet 5', daysAgo(100)),
        model('claude-haiku-5.5', 'Claude Haiku 5.5', daysAgo(2)),
        model('gpt-6.1-sol', 'GPT-6.1 Sol', daysAgo(5)),
        model('grok-4.7', 'Grok 4.7', daysAgo(1)),
        model('glm-5.3', 'GLM-5.3', daysAgo(3)),
      ]),
    ]);

    // Claude Sonnet 5.5 is new too but past the cap, so it keeps its catalog position.
    expect(listedIds(view)).toEqual([
      'grok-4.7',
      'claude-haiku-5.5',
      'glm-5.3',
      'gpt-6.1-sol',
      'deepseek-v4.1-flash',
      'claude-sonnet-5.5',
      'claude-sonnet-5',
    ]);
  });

  it('should not spend pinned slots on models sorted last', () => {
    const view = buildListItems(
      [
        provider('lobehub', [
          model('legacy', 'Legacy', daysAgo(400)),
          model('pro-a', 'Pro A', daysAgo(1)),
          model('pro-b', 'Pro B', daysAgo(1)),
          model('pro-c', 'Pro C', daysAgo(1)),
          model('pro-d', 'Pro D', daysAgo(1)),
          model('new-free', 'New Free', daysAgo(5)),
        ]),
      ],
      { sortModelLast: (modelId) => modelId.startsWith('pro-') },
    );

    expect(listedIds(view)).toEqual(['new-free', 'legacy', 'pro-a', 'pro-b', 'pro-c', 'pro-d']);
  });
});

describe('buildListItems featured models', () => {
  const featuredModels = [{ badge: 'Own quota', modelId: 'auto', providerId: 'lobehub' }];
  const catalog = [
    provider('lobehub', [model('gpt-6-sol', 'GPT-6 Sol', daysAgo(1)), model('auto')]),
    provider('openai', [model('gpt-6-sol', 'GPT-6 Sol')]),
  ];

  it('lists a featured model first in its own provider, ahead of the pinned new models', () => {
    const view = buildListItems(catalog, { currentProvider: 'lobehub', featuredModels });

    expect(view.items[0]).toEqual(
      expect.objectContaining({
        badge: 'Own quota',
        model: expect.objectContaining({ id: 'auto' }),
        type: 'featured-model-item',
      }),
    );
    expect(listedIds(view)).toEqual(['auto', 'gpt-6-sol']);
    expect(listedIds(buildListItems(catalog, { featuredModels, provider: 'openai' }))).toEqual([
      'gpt-6-sol',
    ]);
  });

  it('finds a featured model by search', () => {
    expect(listedIds(buildListItems(catalog, { featuredModels, searchKeyword: 'aut' }))).toEqual([
      'auto',
    ]);
  });

  it('skips a featured model that is not enabled', () => {
    const view = buildListItems([provider('lobehub', [model('gpt-6-sol')])], { featuredModels });

    expect(view.items.some((item) => item.type === 'featured-model-item')).toBe(false);
  });
});

describe('buildListItems favorites', () => {
  const catalog = [
    provider('openai', [model('gpt-6-sol', 'GPT-6 Sol'), model('gpt-6-luna', 'GPT-6 Luna')]),
    provider('lobehub', [
      model('claude-sonnet-5', 'Claude Sonnet 5'),
      model('claude-haiku-5', 'Claude Haiku 5'),
      model('gpt-6-sol', 'GPT-6 Sol'),
    ]),
  ];
  const favoriteModels = [
    { model: 'gpt-6-luna', provider: 'openai' },
    { model: 'gpt-6-sol', provider: 'lobehub' },
  ];

  it('offers no Favorites tab when the host passes no favorites', () => {
    const view = buildListItems(catalog, { currentProvider: 'openai' });

    expect(view.hasFavoritesTab).toBe(false);
    expect(view.activeProvider).toBe('openai');
  });

  it('opens on Favorites, listing stars in rail order, when any starred model is listed', () => {
    const view = buildListItems(catalog, { currentProvider: 'openai', favoriteModels });

    expect(view.hasFavoritesTab).toBe(true);
    expect(view.activeProvider).toBe(FAVORITES_TAB);
    expect(listedIds(view)).toEqual(['gpt-6-sol', 'gpt-6-luna']);
    expect(view.items[0]).toMatchObject({ data: { providers: [{ id: 'lobehub' }] } });
  });

  it('keys a star by provider: the same model from another provider stays unstarred', () => {
    const view = buildListItems(catalog, {
      favoriteModels: [{ model: 'gpt-6-sol', provider: 'openai' }],
    });

    expect(view.items).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ providers: [expect.objectContaining({ id: 'openai' })] }),
      }),
    ]);
  });

  it('does not star a different pair whose ids join to the same text', () => {
    const view = buildListItems(
      [provider('openai', [model('gpt-4o')]), provider('openai-gpt', [model('4o')])],
      { favoriteModels: [{ model: 'gpt-4o', provider: 'openai' }] },
    );

    expect(listedIds(view)).toEqual(['gpt-4o']);
  });

  it('opens on the current provider when no starred model is listed', () => {
    const view = buildListItems(catalog, {
      currentProvider: 'openai',
      favoriteModels: [{ model: 'gone', provider: 'lobehub' }],
    });

    expect(view.hasFavoritesTab).toBe(true);
    expect(view.activeProvider).toBe('openai');
  });

  it('keeps a picked Favorites tab open with no stars, for its empty state', () => {
    const view = buildListItems(catalog, { favoriteModels: [], provider: FAVORITES_TAB });

    expect(view.activeProvider).toBe(FAVORITES_TAB);
    expect(view.items).toEqual([]);
  });

  it('lists starred models first in their provider tab, keeping sunk models last', () => {
    const view = buildListItems(catalog, {
      favoriteModels: [
        { model: 'gpt-6-sol', provider: 'lobehub' },
        { model: 'claude-sonnet-5', provider: 'lobehub' },
      ],
      provider: 'lobehub',
      sortModelLast: (id) => id === 'claude-sonnet-5',
    });

    expect(listedIds(view)).toEqual(['gpt-6-sol', 'claude-haiku-5', 'claude-sonnet-5']);
  });

  it('keeps a featured model above starred ones', () => {
    const view = buildListItems([provider('lobehub', [model('claude-haiku-5'), model('auto')])], {
      favoriteModels: [{ model: 'claude-haiku-5', provider: 'lobehub' }],
      featuredModels: [{ modelId: 'auto', providerId: 'lobehub' }],
      provider: 'lobehub',
    });

    expect(listedIds(view)).toEqual(['auto', 'claude-haiku-5']);
  });

  it('keeps pinned new models above starred ones in a provider tab', () => {
    const view = buildListItems(
      [provider('lobehub', [model('old'), model('starred'), model('fresh', 'Fresh', daysAgo(1))])],
      { favoriteModels: [{ model: 'starred', provider: 'lobehub' }], provider: 'lobehub' },
    );

    expect(listedIds(view)).toEqual(['fresh', 'starred', 'old']);
  });

  describe('recommendations in the Favorites tab', () => {
    const featuredModels = [{ badge: 'Own quota', modelId: 'auto', providerId: 'lobehub' }];
    const recommendedCatalog = [
      provider('lobehub', [
        model('auto'),
        model('old'),
        model('fresh-a', 'Fresh A', daysAgo(1)),
        model('fresh-b', 'Fresh B', daysAgo(2)),
      ]),
      provider('openai', [
        model('fresh-a', 'Fresh A', daysAgo(1)),
        model('fresh-c', 'Fresh C', daysAgo(3)),
        model('fresh-d', 'Fresh D', daysAgo(4)),
        model('fresh-e', 'Fresh E', daysAgo(5)),
        model('fresh-f', 'Fresh F', daysAgo(6)),
        model('starred-old'),
      ]),
    ];

    it('lists featured and unstarred new models above the stars', () => {
      const view = buildListItems(recommendedCatalog, {
        favoriteModels: [
          { model: 'starred-old', provider: 'openai' },
          { model: 'fresh-b', provider: 'lobehub' },
        ],
        featuredModels,
      });

      expect(view.activeProvider).toBe(FAVORITES_TAB);
      // Fresh A appears once, from lobehub; starred Fresh B stays with the stars; Fresh F is past
      // the cap.
      expect(listedIds(view)).toEqual([
        'auto',
        'fresh-a',
        'fresh-c',
        'fresh-d',
        'fresh-e',
        'fresh-b',
        'starred-old',
      ]);
      expect(view.recommendedCount).toBe(5);
      expect(view.items[1]).toMatchObject({ data: { providers: [{ id: 'lobehub' }] } });
    });

    it('drops a new model the user starred from another provider', () => {
      const view = buildListItems(recommendedCatalog, {
        favoriteModels: [{ model: 'fresh-a', provider: 'openai' }],
        featuredModels,
      });

      expect(listedIds(view)).toEqual([
        'auto',
        'fresh-b',
        'fresh-c',
        'fresh-d',
        'fresh-e',
        'fresh-a',
      ]);
      expect(view.recommendedCount).toBe(5);
    });

    it('counts a starred featured model as a star, listing it once among the recommendations', () => {
      const view = buildListItems(recommendedCatalog, {
        favoriteModels: [{ model: 'auto', provider: 'lobehub' }],
        featuredModels,
      });

      expect(view.activeProvider).toBe(FAVORITES_TAB);
      expect(view.favoritesEmpty).toBe(false);
      expect(listedIds(view).filter((id) => id === 'auto')).toHaveLength(1);
      expect(view.recommendedCount).toBe(view.items.length);
    });

    it('recommends a new model from the provider that does not sink it', () => {
      const view = buildListItems(recommendedCatalog, {
        favoriteModels: [],
        provider: FAVORITES_TAB,
        sortModelLast: (modelId, providerId) => modelId === 'fresh-a' && providerId === 'lobehub',
      });

      expect(view.items[0]).toMatchObject({
        data: { model: { id: 'fresh-a' }, providers: [{ id: 'openai' }] },
      });
    });

    it('keeps the recommendations in a picked Favorites tab without stars', () => {
      const view = buildListItems(recommendedCatalog, {
        favoriteModels: [],
        featuredModels,
        provider: FAVORITES_TAB,
      });

      expect(listedIds(view)).toEqual(['auto', 'fresh-a', 'fresh-b', 'fresh-c', 'fresh-d']);
      expect(view.recommendedCount).toBe(5);
      expect(view.favoritesEmpty).toBe(true);
    });
  });

  it('ranks a search row first when the provider it picks is starred', () => {
    // GPT-6 Sol merges lobehub (picked on click) and openai; only openai's star must not lift it.
    const view = buildListItems(catalog, {
      favoriteModels: [
        { model: 'gpt-6-sol', provider: 'openai' },
        { model: 'gpt-6-luna', provider: 'openai' },
      ],
      searchKeyword: 'gpt',
    });

    expect(view.activeProvider).toBeUndefined();
    expect(listedIds(view)).toEqual(['gpt-6-luna', 'gpt-6-sol']);
  });
});

describe('buildListView', () => {
  const catalog = [
    provider('lobehub', [model('claude-sonnet-5', 'Claude Sonnet 5')]),
    provider('openai', [model('gpt-6-sol', 'GPT-6 Sol'), model('gpt-6-terra', 'GPT-6 Terra')]),
  ];

  it('switches providers without sorting their models again', () => {
    const sortModelLast = vi.fn(() => false);
    const built = buildProviderCatalog(catalog, { sortModelLast })!;
    sortModelLast.mockClear();

    const lobehub = buildListView(built, { provider: 'lobehub' });
    const openai = buildListView(built, { provider: 'openai' });

    expect(sortModelLast).not.toHaveBeenCalled();
    expect(lobehub.items).toBe(built.lists.get('lobehub'));
    expect(openai.items).toBe(built.lists.get('openai'));
  });

  it('searches with the sink rule the catalog was built with', () => {
    const built = buildProviderCatalog(catalog, {
      sortModelLast: (modelId) => modelId === 'gpt-6-sol',
    });

    expect(listedIds(buildListView(built, { searchKeyword: 'gpt' }))).toEqual([
      'gpt-6-terra',
      'gpt-6-sol',
    ]);
  });
});

describe('resolveListGuardOptions', () => {
  const featuredModels = [{ modelId: 'auto', providerId: 'lobehub' }];

  it('applies the guard to chat lists, including a list the host narrowed', () => {
    expect(resolveListGuardOptions(false, featuredModels)).toEqual(featuredModels);
  });

  it('keeps generation lists as given', () => {
    expect(resolveListGuardOptions(true, featuredModels)).toBeUndefined();
  });
});
