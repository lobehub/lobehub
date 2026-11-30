import type { AiModelForSelect } from 'model-bank';
import { describe, expect, it } from 'vitest';

import type { EnabledProviderWithModels } from '@/types/aiProvider';

import { FEATURED_CATEGORY_ID, OTHER_CATEGORY_ID } from '../const';
import {
  buildListItems,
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

const categoryIds = ({ categories }: ModelListView) => categories.map((item) => item.id);

describe('buildListItems categories', () => {
  const catalog = [
    provider('lobehub', [
      model('claude-sonnet-5', 'Claude Sonnet 5'),
      model('gpt-6-sol', 'GPT-6 Sol'),
      model('legacy', 'Legacy'),
      model('claude-haiku-4.5', 'Claude Haiku 4.5'),
      model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
    ]),
  ];

  it('lists one category per vendor in catalog order, with unknown models last', () => {
    const view = buildListItems(catalog);

    expect(categoryIds(view)).toEqual([
      'series:Claude',
      'series:OpenAI',
      'series:DeepSeek',
      OTHER_CATEGORY_ID,
    ]);
    expect(view.categories[0]).toEqual({
      iconModelId: 'claude-sonnet-5',
      id: 'series:Claude',
      name: 'Claude',
    });
  });

  it('opens on the category of the current model', () => {
    const view = buildListItems(catalog, {
      activeModel: { model: 'deepseek-v4.1-flash', provider: 'lobehub' },
    });

    expect(view.activeCategory).toBe('series:DeepSeek');
    expect(listedIds(view)).toEqual(['deepseek-v4.1-flash']);
  });

  it('opens on the first category when the current model is not listed', () => {
    const view = buildListItems(catalog, { activeModel: { model: 'gone', provider: 'lobehub' } });

    expect(view.activeCategory).toBe('series:Claude');
    expect(listedIds(view)).toEqual(['claude-sonnet-5', 'claude-haiku-4.5']);
  });

  it('lists only the picked category, and ignores a pick that no longer exists', () => {
    const activeModel = { model: 'gpt-6-sol', provider: 'lobehub' };

    expect(
      listedIds(buildListItems(catalog, { activeModel, category: OTHER_CATEGORY_ID })),
    ).toEqual(['legacy']);
    expect(buildListItems(catalog, { activeModel, category: 'series:Grok' }).activeCategory).toBe(
      'series:OpenAI',
    );
  });

  it('searches every category at once', () => {
    const view = buildListItems(catalog, {
      category: 'series:Claude',
      // Matches model names only; the provider name `lobehub` has no `s`.
      searchKeyword: 's',
    });

    expect(view.activeCategory).toBeUndefined();
    expect(listedIds(view)).toEqual(['claude-sonnet-5', 'gpt-6-sol', 'deepseek-v4.1-flash']);
  });

  it('keeps only the matching providers in a row found by provider name', () => {
    const view = buildListItems(
      [
        provider('openai', [model('gpt-6-sol', 'GPT-6 Sol')]),
        provider('githubcopilot', [model('gpt-6-sol', 'GPT-6 Sol')]),
      ],
      { searchKeyword: 'copilot' },
    );

    expect(view.items).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          providers: [expect.objectContaining({ id: 'githubcopilot' })],
        }),
        type: 'model-item-single',
      }),
    ]);
  });

  it('merges a model several providers serve into one row', () => {
    const view = buildListItems(
      [
        provider('openai', [model('gpt-6-sol', 'GPT-6 Sol')]),
        provider('lobehub', [model('gpt-6-sol', 'GPT-6 Sol')]),
      ],
      { category: 'series:OpenAI' },
    );

    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({
      // lobehub first
      data: { providers: [{ id: 'lobehub' }, { id: 'openai' }] },
      type: 'model-item-multiple',
    });
  });

  it('returns the empty-provider row and no categories without providers', () => {
    expect(buildListItems([])).toEqual({ categories: [], items: [{ type: 'no-provider' }] });
  });
});

describe('buildListItems ordering', () => {
  it('should stably move matching models after other models within a category', () => {
    const view = buildListItems(
      [provider('lobehub', [model('pro-a'), model('normal-a'), model('pro-b'), model('normal-b')])],
      {
        category: OTHER_CATEGORY_ID,
        sortModelLast: (modelId, providerId) =>
          providerId === 'lobehub' && modelId.startsWith('pro-'),
      },
    );

    expect(listedIds(view)).toEqual(['normal-a', 'normal-b', 'pro-a', 'pro-b']);
  });

  it('should not move a row last when another provider remains available', () => {
    const view = buildListItems(
      [
        provider('lobehub', [model('mixed-pro', 'Mixed'), model('lobehub-pro'), model('normal')]),
        provider('openai', [model('mixed-pro', 'Mixed')]),
      ],
      {
        category: OTHER_CATEGORY_ID,
        sortModelLast: (modelId, providerId) => providerId === 'lobehub' && modelId.includes('pro'),
      },
    );

    expect(listedIds(view)).toEqual(['mixed-pro', 'normal', 'lobehub-pro']);
  });

  it('lists the pinned new models in the featured category, first in the rail', () => {
    const view = buildListItems(
      [
        provider('lobehub', [
          model('claude-fable-5.1', 'Claude Fable 5.1', daysAgo(3)),
          model('gpt-6-astra', 'GPT-6 Astra', daysAgo(1)),
          model('deepseek-v4-pro', 'DeepSeek V4 Pro', daysAgo(200)),
        ]),
      ],
      { category: FEATURED_CATEGORY_ID },
    );

    expect(categoryIds(view)[0]).toBe(FEATURED_CATEGORY_ID);
    expect(listedIds(view)).toEqual(['gpt-6-astra', 'claude-fable-5.1']);
  });

  it('has no featured category without featured or new models', () => {
    const view = buildListItems([provider('lobehub', [model('gpt-6-sol', 'GPT-6 Sol')])]);

    expect(categoryIds(view)).toEqual(['series:OpenAI']);
  });

  it('should pin only the newest new models, keeping them first inside their vendor', () => {
    expect(MAX_PINNED_NEW_MODELS).toBe(4);

    const catalog = [
      provider('lobehub', [
        model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', daysAgo(200)),
        model('claude-sonnet-5.5', 'Claude Sonnet 5.5', daysAgo(6)),
        model('claude-sonnet-5', 'Claude Sonnet 5', daysAgo(100)),
        model('claude-haiku-5.5', 'Claude Haiku 5.5', daysAgo(2)),
        model('gpt-6.1-sol', 'GPT-6.1 Sol', daysAgo(5)),
        model('gpt-6-sol', 'GPT-6 Sol', daysAgo(10)),
        model('grok-4.7', 'Grok 4.7', daysAgo(1)),
        model('glm-5.3', 'GLM-5.3', daysAgo(3)),
      ]),
    ];

    expect(listedIds(buildListItems(catalog, { category: FEATURED_CATEGORY_ID }))).toEqual([
      'grok-4.7',
      'claude-haiku-5.5',
      'glm-5.3',
      'gpt-6.1-sol',
    ]);
    // Claude Sonnet 5.5 is new too but past the cap, so it keeps its catalog position.
    expect(listedIds(buildListItems(catalog, { category: 'series:Claude' }))).toEqual([
      'claude-haiku-5.5',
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
      { category: OTHER_CATEGORY_ID, sortModelLast: (modelId) => modelId.startsWith('pro-') },
    );

    expect(listedIds(view)).toEqual(['new-free', 'legacy', 'pro-a', 'pro-b', 'pro-c', 'pro-d']);
  });

  it('should group pinned new models by vendor series, keeping catalog order inside a series', () => {
    const view = buildListItems(
      [
        provider('lobehub', [
          model('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', daysAgo(200)),
          model('claude-sonnet-5.5', 'Claude Sonnet 5.5', daysAgo(4)),
          model('claude-haiku-5.5', 'Claude Haiku 5.5', daysAgo(1)),
          model('gpt-6.1-sol', 'GPT-6.1 Sol', daysAgo(2)),
          model('grok-4.7', 'Grok 4.7', daysAgo(3)),
        ]),
      ],
      { category: FEATURED_CATEGORY_ID },
    );

    expect(listedIds(view)).toEqual([
      'claude-sonnet-5.5',
      'claude-haiku-5.5',
      'gpt-6.1-sol',
      'grok-4.7',
    ]);
  });
});

describe('buildListItems featured models', () => {
  const featuredModels = [{ badge: 'Own quota', modelId: 'auto', providerId: 'lobehub' }];

  it('lists a featured model first in the featured category, out of its vendor category', () => {
    const catalog = [provider('lobehub', [model('gpt-6-sol', 'GPT-6 Sol'), model('auto')])];
    const featured = buildListItems(catalog, {
      activeModel: { model: 'auto', provider: 'lobehub' },
      featuredModels,
    });

    expect(featured.activeCategory).toBe(FEATURED_CATEGORY_ID);
    expect(featured.items).toEqual([
      expect.objectContaining({
        badge: 'Own quota',
        model: expect.objectContaining({ id: 'auto' }),
        type: 'featured-model-item',
      }),
    ]);
    // `auto` matches no vendor icon, yet the featured category keeps it out of "Other".
    expect(categoryIds(featured)).toEqual([FEATURED_CATEGORY_ID, 'series:OpenAI']);
  });

  it('finds a featured model by search', () => {
    const view = buildListItems([provider('lobehub', [model('gpt-6-sol'), model('auto')])], {
      featuredModels,
      searchKeyword: 'aut',
    });

    expect(listedIds(view)).toEqual(['auto']);
  });

  it('skips a featured model that is not enabled', () => {
    const view = buildListItems([provider('lobehub', [model('gpt-6-sol')])], { featuredModels });

    expect(categoryIds(view)).toEqual(['series:OpenAI']);
    expect(view.items.some((item) => item.type === 'featured-model-item')).toBe(false);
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
