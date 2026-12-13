import { describe, expect, it } from 'vitest';

import {
  createCatalogIdResolver,
  getProfileEnabledToolIds,
  hasProfileToolId,
} from './profileToolIdentifier';

// #18708: the agent's `plugins` holds a Market skill's slug while the skill
// catalog lists it under its download-URL identifier (or the reverse), and
// the profile reset every such checkbox after a restart.
const slug = 'openclaw-skills-homebrew';
const urlId = `url.market.lobehub.com.api.v1.skills.${slug}.download`;

describe('profile skill checkboxes', () => {
  it.each([
    ['the slug, catalog lists the URL form', [slug], urlId],
    ['the URL form, catalog lists the slug', [urlId], slug],
    ['the URL form on both sides', [urlId], urlId],
    ['the slug on both sides', [slug], slug],
  ])('is checked when the agent entry is %s', (_, plugins, catalogId) => {
    const enabled = getProfileEnabledToolIds([], plugins, []);

    expect(hasProfileToolId(enabled, catalogId)).toBe(true);
  });

  it('stays checked for an explicit auto entry and unchecked for a disabled one', () => {
    expect(
      hasProfileToolId(
        getProfileEnabledToolIds([], [{ identifier: slug, mode: 'auto' }], []),
        urlId,
      ),
    ).toBe(true);
    expect(
      hasProfileToolId(
        getProfileEnabledToolIds([], [{ identifier: urlId, mode: 'disabled' }], []),
        slug,
      ),
    ).toBe(false);
  });

  it('unchecks an implicitly offered item the agent switched off under the other form', () => {
    expect(hasProfileToolId(getProfileEnabledToolIds([urlId], [], [slug]), urlId)).toBe(false);
  });

  it('leaves unrelated identifiers unchecked', () => {
    expect(hasProfileToolId(getProfileEnabledToolIds([], [slug], []), 'other-skill')).toBe(false);
  });
});

describe('createCatalogIdResolver', () => {
  it('lists a config entry under the identifier its skill is installed with', () => {
    const toCatalogId = createCatalogIdResolver([urlId, 'web-search']);

    expect(toCatalogId(slug)).toBe(urlId);
    expect(toCatalogId(urlId)).toBe(urlId);
    expect(toCatalogId('web-search')).toBe('web-search');
    expect(toCatalogId('not-installed')).toBe('not-installed');
  });
});
