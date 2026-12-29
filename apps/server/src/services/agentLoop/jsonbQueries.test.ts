// @vitest-environment node
import { expect, it } from 'vitest';

import { findJsonbNullTests } from '@/database/models/__tests__/jsonbNullTestGuard';

// Host-side queries live outside the database package's source scan. A stock
// PostgreSQL fixture cannot catch pg_search planner failures on BM25 tables.
it('keeps extracted JSONB null tests out of loop host queries', () => {
  expect(findJsonbNullTests([import.meta.dirname], import.meta.dirname)).toEqual([]);
});
