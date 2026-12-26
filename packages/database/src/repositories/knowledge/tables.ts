import { alias } from 'drizzle-orm/pg-core';

import { documents, files } from '../../schemas';

/**
 * Both UNION arms reach the same two tables, and the file arm joins `documents`
 * to pick up the derived page that backs a file — so the tables are aliased
 * once here and every listing predicate is an ordinary typed drizzle condition.
 */
export const f = alias(files, 'f');
export const d = alias(documents, 'd');
