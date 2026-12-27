import { describe, expect, it } from 'vitest';

import { litexmlToText } from './litexmlToText';

describe('litexmlToText', () => {
  it('keeps the words and drops the tags', () => {
    expect(litexmlToText('<p id="a1"><b>Ship</b> on\n <i>Friday</i></p>')).toBe('Ship on Friday');
  });

  it('decodes each entity once', () => {
    expect(litexmlToText('<p>a &lt; b &amp;&amp; c, &amp;lt;</p>')).toBe('a < b && c, &lt;');
  });

  it('has nothing to say about a node without words', () => {
    expect(litexmlToText('<hr id="x" />')).toBe('');
  });
});
