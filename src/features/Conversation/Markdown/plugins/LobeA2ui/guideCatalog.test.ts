import { inlineVisualsCatalogIndex, inlineVisualsPrompt } from '@lobechat/prompts';
import { A2UI_AUTHORING_CATALOG_DOCUMENT } from '@lobehub/a2ui/catalog';
import { catalogIndex } from '@lobehub/a2ui/prompt/index';
import { validateSurface } from '@lobehub/a2ui/validate';
import { describe, expect, it } from 'vitest';

import { inlineFencesOf, parseInlineSurface } from './inlineSurface';

describe('inline visuals guide', () => {
  it('ships the component list the A2UI catalog generates', () => {
    expect(inlineVisualsCatalogIndex).toBe(catalogIndex(A2UI_AUTHORING_CATALOG_DOCUMENT));
  });

  it('gives the model the whole component list', () => {
    expect(inlineVisualsPrompt).toContain(inlineVisualsCatalogIndex);
  });

  it('shows only examples the card validator accepts', () => {
    const fences = inlineFencesOf(inlineVisualsPrompt);

    expect(fences.length).toBeGreaterThan(0);
    for (const fence of fences) {
      const operations = parseInlineSurface(fence.body, { surfaceId: 'inline_example_0' });
      const result = operations ? validateSurface(operations) : { errors: ['not JSON'], ok: false };
      expect(result.ok ? [] : result.errors).toEqual([]);
    }
  });
});
