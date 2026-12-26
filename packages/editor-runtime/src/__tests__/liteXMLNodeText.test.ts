import { describe, expect, it } from 'vitest';

import { findBlocksByText } from '../liteXMLNodeText';

const DOCUMENT = `<root>
  <h2 id="h1"><span id="s1">Daily log</span></h2>
  <p id="p1"><span id="s2">12/21 </span><span id="s3" bold="true">shipped</span><span id="s4"> A &amp; B</span></p>
  <ul id="u1">
    <li id="l1"><span id="s5">Parent item</span>
      <ul id="u2"><li id="l2"><span id="s6">Child item</span></li></ul>
    </li>
  </ul>
  <p id="p2"><span id="s7">Parent item again</span></p>
</root>`;

const idsOf = (quote: string) => findBlocksByText(DOCUMENT, quote).map(({ id }) => id);

describe('findBlocksByText', () => {
  it('finds a block by its text across spans, entities and Markdown markers', () => {
    expect(idsOf('12/21 shipped A & B')).toEqual(['p1']);
    expect(idsOf('12/21 shipped')).toEqual(['p1']);
    expect(idsOf('## Daily log')).toEqual(['h1']);
  });

  it('returns the innermost block, not the lists around it', () => {
    expect(idsOf('Child item')).toEqual(['l2']);
    expect(findBlocksByText(DOCUMENT, 'Child')).toEqual([{ id: 'l2', tag: 'li' }]);
  });

  it('returns every block a quote may come from, and none for a mistyped id', () => {
    expect(idsOf('Parent item')).toEqual(['p2', 'l1'].sort());
    expect(idsOf('zz9x8y7w')).toEqual([]);
    expect(idsOf('12')).toEqual([]);
  });
});
