import { describe, expect, it } from 'vitest';

import { activityPrompt } from './activity';
import { contextPrompt } from './context';
import { identityPrompt } from './identity';
import { preferencePrompt } from './preference';

/**
 * @example
 * All memory-list prompts instruct the model to return `{ "memories": [...] }`.
 */
describe('memory layer prompt output contracts', () => {
  /**
   * @example
   * An empty extraction is returned as `{ "memories": [] }`, never `[]`.
   */
  it.each([
    ['activity', activityPrompt],
    ['context', contextPrompt],
    ['preference', preferencePrompt],
  ])('%s prompt matches the memory-list schema', (_layer, prompt) => {
    /**
     * @example
     * `{ "memories": [] }` is present while contradictory bare-array instructions are absent.
     */
    expect({
      hasEmptyObjectExample: prompt.includes('{ "memories": [] }'),
      hasMemoryLayerField: prompt.includes('memoryLayer'),
      requestsBareArray: /Return (?:an|a JSON) \*{0,2}array/i.test(prompt),
    }).toEqual({
      hasEmptyObjectExample: true,
      hasMemoryLayerField: false,
      requestsBareArray: false,
    });
  });

  /**
   * @example
   * With `language = 'English'`, a Chinese conversation still yields English memories.
   */
  it.each([
    ['activity', activityPrompt],
    ['context', contextPrompt],
    ['identity', identityPrompt],
    ['preference', preferencePrompt],
  ])('%s prompt asks for one output language', (_layer, prompt) => {
    expect(prompt).toContain('{{ language }}');
    expect(prompt).not.toMatch(/preserve the original language/i);
  });

  /**
   * @example
   * Identity actions are direct root properties.
   */
  it('matches the identity actions schema', () => {
    /**
     * @example
     * The prompt contains `{ "add": [], "update": [], "remove": [] }` without a wrapper.
     */
    expect({
      hasActionsExample: identityPrompt.includes('{ "add": [], "update": [], "remove": [] }'),
      hasLegacyWrapper: identityPrompt.includes('withIdentities'),
      hasUnexpectedActionsWrapper: identityPrompt.includes('{ "actions":'),
    }).toEqual({
      hasActionsExample: true,
      hasLegacyWrapper: false,
      hasUnexpectedActionsWrapper: false,
    });
  });
});
