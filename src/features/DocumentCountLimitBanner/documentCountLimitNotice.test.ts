import { describe, expect, it } from 'vitest';

import { resolveDocumentCountLimitNotice } from './documentCountLimitNotice';

describe('resolveDocumentCountLimitNotice', () => {
  it('returns undefined when unlimited, unknown or below 80% of the cap', () => {
    expect(resolveDocumentCountLimitNotice({ limit: undefined, used: 20 })).toBeUndefined();
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: undefined })).toBeUndefined();
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 0 })).toBeUndefined();
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 7 })).toBeUndefined();
    expect(resolveDocumentCountLimitNotice({ limit: 200, used: 159 })).toBeUndefined();
  });

  it('returns near when usage reaches at least 80% of the cap without hitting it', () => {
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 8 })).toEqual({
      kind: 'near',
      limit: 10,
      used: 8,
    });
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 9 })).toEqual({
      kind: 'near',
      limit: 10,
      used: 9,
    });
    expect(resolveDocumentCountLimitNotice({ limit: 200, used: 160 })).toEqual({
      kind: 'near',
      limit: 200,
      used: 160,
    });
  });

  it('returns reached when usage is at or above the cap', () => {
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 10 })).toEqual({
      kind: 'reached',
      limit: 10,
      used: 10,
    });
    expect(resolveDocumentCountLimitNotice({ limit: 10, used: 25 })).toEqual({
      kind: 'reached',
      limit: 10,
      used: 25,
    });
  });
});
