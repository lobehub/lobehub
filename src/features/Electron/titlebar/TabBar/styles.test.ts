import { describe, expect, it } from 'vitest';

// Read as source rather than exercised through a rendered tab: the rule under test is a
// style TabItem applies at the icon tier, and a happy-dom render reproduces neither the
// cascade nor the thing that makes it wrong — the tier landing a whole spring ahead of
// the width it describes.
import source from './styles.ts?raw';
import { TAB_ICON_SIZE, TAB_INLINE_INSET } from './tabLayout';

const styleBody = (key: string): string => {
  const start = source.indexOf(`${key}: {`);
  if (start < 0) throw new Error(`style not found: ${key}`);

  const open = source.indexOf('{', start);
  let depth = 0;

  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }

  throw new Error(`unbalanced style: ${key}`);
};

describe('icon tier', () => {
  const body = styleBody('tabTitleHidden');

  // Geometry belongs to the springs in TabItem, which arrive with the width. Anything here
  // lands on the tier flip instead, a whole spring earlier.
  it('moves nothing', () => {
    expect(body).not.toMatch(/padding|margin|justifyContent|gap\s*:|width\s*:|flex\s*:/i);
  });

  it('fades the title rather than collapsing it', () => {
    expect(body).toMatch(/opacity:\s*0/);
  });
});

describe('layout constants', () => {
  // StyleX cannot read the imported constants, so the stylesheet carries copies.
  it('mirrors tabLayout', () => {
    expect(source).toContain(`const TAB_ICON_SIZE = '${TAB_ICON_SIZE}px';`);
    expect(source).toContain(`const TAB_INLINE_INSET = '${TAB_INLINE_INSET}px';`);
  });
});
