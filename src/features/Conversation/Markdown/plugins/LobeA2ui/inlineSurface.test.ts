import { describe, expect, it } from 'vitest';

import {
  inlineFencesOf,
  inlineSurfaceId,
  parseInlineSurface,
  parseInlineSurfaceId,
  readStreamingSurface,
} from './inlineSurface';

const componentsOf = (operations: any[] | undefined) =>
  operations?.find((operation) => operation.updateComponents)?.updateComponents.components;

describe('parseInlineSurface', () => {
  it('reads a lone component as a one-component surface', () => {
    const operations = parseInlineSurface(
      '{"id":"root","component":"FollowUp","items":["Plan a half day","Find indoor play"]}',
    );

    expect(componentsOf(operations)).toEqual([
      { component: 'FollowUp', id: 'root', items: ['Plan a half day', 'Find indoor play'] },
    ]);
  });

  it('wraps a bare component list into a surface', () => {
    const operations = parseInlineSurface('[{"id":"root","component":"Text","text":"hi"}]', {
      surfaceId: 'inline_a',
    });

    expect(operations?.[0]).toMatchObject({ createSurface: { surfaceId: 'inline_a' } });
    expect(componentsOf(operations)).toEqual([{ component: 'Text', id: 'root', text: 'hi' }]);
  });

  it('renames ids that are not identifiers, and every reference to them', () => {
    const operations = parseInlineSurface(
      '[{"id":"root","component":"Column","children":["pre-money","2nd"]},{"id":"pre-money","component":"Text","text":"a"},{"id":"2nd","component":"Text","text":"b"}]',
    );

    expect(componentsOf(operations)).toEqual([
      { children: ['pre_money', 'c_2nd'], component: 'Column', id: 'root' },
      { component: 'Text', id: 'pre_money', text: 'a' },
      { component: 'Text', id: 'c_2nd', text: 'b' },
    ]);
  });

  it('closes a block the model left unbalanced only when asked to be lenient', () => {
    const source = '[{"id":"root","component":"Text","text":"hi"}';

    expect(parseInlineSurface(source)).toBeUndefined();
    expect(componentsOf(parseInlineSurface(source, { lenient: true }))).toEqual([
      { component: 'Text', id: 'root', text: 'hi' },
    ]);
  });
});

describe('readStreamingSurface', () => {
  const candidates = (source: string) => readStreamingSurface(source, 's').map(componentsOf);

  it('offers the whole prefix, then the last component without its unfinished item, then without it', () => {
    const source =
      '[{"id":"root","component":"Column","children":["a","b"]},{"id":"a","component":"Text","text":"one"},{"id":"b","component":"Timeline","items":[{"title":"x"},{"title":"y","descr';

    expect(candidates(source)).toEqual([
      [
        { children: ['a', 'b'], component: 'Column', id: 'root' },
        { component: 'Text', id: 'a', text: 'one' },
        { component: 'Timeline', id: 'b', items: [{ title: 'x' }, { title: 'y' }] },
      ],
      [
        { children: ['a', 'b'], component: 'Column', id: 'root' },
        { component: 'Text', id: 'a', text: 'one' },
        { component: 'Timeline', id: 'b', items: [{ title: 'x' }] },
      ],
      [
        { children: ['a'], component: 'Column', id: 'root' },
        { component: 'Text', id: 'a', text: 'one' },
      ],
    ]);
  });

  it('drops children that have not been written yet', () => {
    const [first] = candidates(
      '[{"id":"root","component":"Column","children":["a","b"]},{"id":"a"',
    );

    expect(first).toEqual([{ children: [], component: 'Column', id: 'root' }]);
  });

  it('holds back a chart until its first data point arrives', () => {
    const source =
      '[{"id":"root","component":"Column","children":["n","chart"]},{"id":"n","component":"Stat","label":"A","value":"1"},{"id":"chart","component":"BarChart","data":[';

    expect(candidates(source)[0]).toEqual([
      { children: ['n'], component: 'Column', id: 'root' },
      { component: 'Stat', id: 'n', label: 'A', value: '1' },
    ]);
  });

  it('has nothing to draw before the first component names itself', () => {
    expect(candidates('[{"id":"ro')).toEqual([]);
    expect(candidates('not json')).toEqual([]);
  });
});

describe('inline surface ids', () => {
  it('round-trips a message id that has underscores of its own', () => {
    const id = inlineSurfaceId('msg_a_b', 2);

    expect(id).toBe('inline_msg_a_b_2');
    expect(parseInlineSurfaceId(id)).toEqual({ index: 2, messageId: 'msg_a_b' });
  });

  it.each(['card_1', 'inline_', 'inline_msg', 'inline_msg_x'])('rejects %s', (id) => {
    expect(parseInlineSurfaceId(id)).toBeUndefined();
  });
});

describe('inlineFencesOf', () => {
  it('lists the a2ui fences of a message in order, with their bodies and variants', () => {
    const content = [
      'Intro',
      '```a2ui card',
      '[{"id":"root","component":"Text","text":"a"}]',
      '```',
      '```json',
      '{"x":1}',
      '```',
      '```a2ui',
      '[{"id":"root","component":"Text","text":"b"}]',
      '```',
    ].join('\n');

    expect(inlineFencesOf(content)).toEqual([
      { body: '[{"id":"root","component":"Text","text":"a"}]', variant: 'card' },
      { body: '[{"id":"root","component":"Text","text":"b"}]', variant: 'flat' },
    ]);
  });
});
