import { describe, expect, it } from 'vitest';

import { pageAfterRemove, personDisplayName, personSecondaryText, selectionNames } from './utils';

describe('pageAfterRemove', () => {
  it('stays put while the page still has rows left', () => {
    expect(pageAfterRemove({ page: 2, rowsOnPage: 20 })).toBe(2);
    expect(pageAfterRemove({ page: 2, rowsOnPage: 2 })).toBe(2);
  });

  it('steps back when the deleted row was the last one on the page', () => {
    // Pages are offset-based: one row on page 2 means it is the last page, so
    // removing that row would leave the admin on an empty list.
    expect(pageAfterRemove({ page: 2, rowsOnPage: 1 })).toBe(1);
    expect(pageAfterRemove({ page: 5, rowsOnPage: 1 })).toBe(4);
  });

  it('never goes before the first page', () => {
    expect(pageAfterRemove({ page: 1, rowsOnPage: 1 })).toBe(1);
  });
});

describe('personDisplayName', () => {
  it('prefers the display name, then the account, then the email', () => {
    expect(personDisplayName({ fullName: 'Alice Zhang', userId: 'u1', username: 'alice' })).toBe(
      'Alice Zhang',
    );
    expect(personDisplayName({ fullName: '', userId: 'u2', username: 'bob' })).toBe('bob');
    expect(personDisplayName({ email: 'carol@example.com', userId: 'u3' })).toBe(
      'carol@example.com',
    );
  });

  it('falls back to the id only when the account has nothing to show', () => {
    expect(personDisplayName({ userId: 'u4' })).toBe('u4');
  });
});

describe('personSecondaryText', () => {
  it('omits the secondary line when it would repeat the name', () => {
    expect(personSecondaryText({ email: 'alice@example.com', userId: 'u1' })).toBeUndefined();
  });

  it('shows the email under a display name', () => {
    expect(
      personSecondaryText({ email: 'alice@example.com', fullName: 'Alice', userId: 'u1' }),
    ).toBe('alice@example.com');
  });

  it('prefers the email over the account when both are present', () => {
    expect(
      personSecondaryText({ email: 'alice@example.com', userId: 'u1', username: 'alice' }),
    ).toBe('alice@example.com');
  });
});

describe('selectionNames', () => {
  const people = [
    { fullName: 'Alice', userId: 'u1' },
    { fullName: 'Bob', userId: 'u2' },
  ];

  it('keeps the order in which people were picked', () => {
    expect(selectionNames(['u2', 'u1'], people)).toEqual([
      { name: 'Bob', userId: 'u2' },
      { name: 'Alice', userId: 'u1' },
    ]);
  });

  it('keeps a picked person whose row left the filtered result', () => {
    // The keyword changed and u2 is no longer in the window; the admin's
    // selection must not silently lose a name.
    expect(selectionNames(['u2'], [])).toEqual([{ name: 'u2', userId: 'u2' }]);
  });
});
