import { describe, expect, it } from 'vitest';

import { uniqueImportClientIds } from './uniqueImportClientIds';

const chain = (...entries: [string, string | null][]) =>
  entries.map(([clientId, parentClientId]) => ({ clientId, parentClientId }));

const repeated = chain(
  ['u1', null],
  ['call-0', 'u1'],
  ['result-0', 'call-0'],
  ['call-0', 'result-0'],
  ['result-0', 'call-0'],
  ['a1', 'result-0'],
);

describe('uniqueImportClientIds', () => {
  it('returns the same messages when no id repeats', () => {
    const messages = chain(['u1', null], ['a1', 'u1']);

    expect(uniqueImportClientIds(messages)).toBe(messages);
  });

  it('renames repeats and keeps the chain linear', () => {
    expect(uniqueImportClientIds(repeated)).toEqual(
      chain(
        ['u1', null],
        ['call-0', 'u1'],
        ['result-0', 'call-0'],
        ['call-0~2', 'result-0'],
        ['result-0~2', 'call-0~2'],
        ['a1', 'result-0~2'],
      ),
    );
  });

  it('gives a grown transcript the same ids for its old part', () => {
    const grown = [...repeated, ...chain(['call-0', 'a1'], ['result-0', 'call-0'])];

    const before = uniqueImportClientIds(repeated);
    const after = uniqueImportClientIds(grown);

    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toEqual(
      chain(['call-0~3', 'a1'], ['result-0~3', 'call-0~3']),
    );
  });

  it('changes nothing when run on its own output', () => {
    const once = uniqueImportClientIds(repeated);

    expect(uniqueImportClientIds(once)).toBe(once);
  });

  it('never picks an id another message already has', () => {
    const ids = uniqueImportClientIds(chain(['a', null], ['a~2', 'a'], ['a', 'a~2'])).map(
      (message) => message.clientId,
    );

    expect(new Set(ids).size).toBe(3);
  });
});
