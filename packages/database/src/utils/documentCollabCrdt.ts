import { PAGE_COLLAB_CRDT_METADATA_KEY, type PageCollabCrdt } from '@lobechat/const';
import { type SQL, sql } from 'drizzle-orm';

import { documents } from '../schemas';

// A constant, inlined: a bound key leaves `jsonb -> $1` ambiguous between text and int.
const KEY = sql.raw(`'${PAGE_COLLAB_CRDT_METADATA_KEY}'`);

/** Caller-supplied metadata without the server-owned collaboration format. */
export const withoutCollabCrdt = <T>(metadata: T): T => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
  if (!(PAGE_COLLAB_CRDT_METADATA_KEY in metadata)) return metadata;
  const { [PAGE_COLLAB_CRDT_METADATA_KEY]: _ignored, ...rest } = metadata as Record<
    string,
    unknown
  >;
  return rest as T;
};

const asJsonb = (value: Record<string, unknown> | null | undefined) =>
  value == null ? sql`NULL` : sql`${JSON.stringify(value)}::jsonb`;

/**
 * The metadata a save stores: the caller's, with the format the page's room runs
 * on kept as stored. Clients save metadata they read earlier (an emoji change
 * spreads the cached row's metadata), so a copy read before the page moved to
 * Loro would otherwise move it back.
 */
export const keepStoredCollabCrdt = (next: Record<string, unknown> | null | undefined): SQL =>
  sql`CASE WHEN NOT coalesce(jsonb_exists(${documents.metadata}, ${KEY}), false) THEN ${asJsonb(next)} ELSE coalesce(${asJsonb(next)}, '{}'::jsonb) || jsonb_build_object(${KEY}::text, ${documents.metadata} -> ${KEY}) END`;

/** The stored metadata with the page's collaboration format set to `crdt`. */
export const withCollabCrdt = (crdt: PageCollabCrdt): SQL =>
  sql`coalesce(${documents.metadata}, '{}'::jsonb) || jsonb_build_object(${KEY}::text, ${crdt}::text)`;
