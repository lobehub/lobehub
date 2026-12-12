/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from 'vitest';

import { followsLink } from './followsLink';

describe('followsLink', () => {
  it('is true for a click on a link or anything inside one', () => {
    const link = document.createElement('a');
    link.href = '/agent/agt_1/tpc_1';
    const label = document.createElement('span');
    link.append(label);

    expect(followsLink(link)).toBe(true);
    expect(followsLink(label)).toBe(true);
  });

  it('is false for controls that do not navigate', () => {
    const button = document.createElement('button');
    const anchorWithoutHref = document.createElement('a');

    expect(followsLink(button)).toBe(false);
    expect(followsLink(anchorWithoutHref)).toBe(false);
    expect(followsLink(null)).toBe(false);
  });
});
