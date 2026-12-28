import type { SearchMemoryParams, UserMemoryActivityWithoutVectors } from '@lobechat/types';
import pMap from 'p-map';

import type { UserMemoryQueryContext } from './context';
import { scoreHybridCandidates } from './scoring';
import { buildRetrievalQuery, combineEmbeddings } from './utils';

/**
 * Each query is matched on its own and the hits are unioned. Joining the queries into one
 * string asked BM25 for every term of every query in the same field (conjunction mode), so
 * several short queries matched almost nothing. A filter-only search (no query) still runs once;
 * at most {@link MAX_LEXICAL_QUERIES} lexical queries run per layer to bound the database load.
 */
const MAX_LEXICAL_QUERIES = 5;
const LEXICAL_QUERY_CONCURRENCY = 3;

const lexicalQueries = (queries: string[]): (string | undefined)[] =>
  queries.length > 0 ? queries.slice(0, MAX_LEXICAL_QUERIES) : [undefined];

/**
 * Context too long for the lexical leg is too long to fuzzy-match as well: comparing a whole
 * conversation with every field of every candidate says little and blocks the event loop for
 * seconds.
 */
const fuzzyQueries = (params: { lexicalSearch: boolean; queries: string[] }) =>
  params.lexicalSearch ? params.queries : [];

interface ActivityLists {
  lexicalLists: UserMemoryActivityWithoutVectors[][];
  semanticLists: UserMemoryActivityWithoutVectors[][];
}

const REFILL_GROWTH = 4;

const matterOf = (item: UserMemoryActivityWithoutVectors) => item.dossierId ?? item.id;

/**
 * Search shows one activity per dossier, so a dossier with a long history can take the whole
 * retrieval window and hide every other matter. Widen the window until there is one matter more
 * than `wanted` (which is what tells the caller there are more) or no list has rows left.
 *
 * Only matters missing from the first window are added, one row each, so the candidates to score
 * stay few however far the window grows.
 */
const refillMatters = async (
  first: ActivityLists,
  options: {
    limit: number;
    retrieve: (window: number) => Promise<ActivityLists>;
    wanted: number;
  },
): Promise<ActivityLists> => {
  const allLists = (lists: ActivityLists) => [...lists.lexicalLists, ...lists.semanticLists];
  const firstMatters = new Set(allLists(first).flat().map(matterOf));
  const addNewMatters = (base: UserMemoryActivityWithoutVectors[], wider = base) => {
    const seen = new Set(firstMatters);
    const added = wider.filter((item) => {
      const matter = matterOf(item);
      if (seen.has(matter)) return false;
      seen.add(matter);
      return true;
    });
    return [...base, ...added];
  };

  let result = first;
  let retrieved = first;
  let window = options.limit;
  while (
    new Set(allLists(result).flat().map(matterOf)).size <= options.wanted &&
    allLists(retrieved).some((list) => list.length >= window)
  ) {
    window *= REFILL_GROWTH;
    retrieved = await options.retrieve(window);
    result = {
      lexicalLists: first.lexicalLists.map((list, i) =>
        addNewMatters(list, retrieved.lexicalLists[i]),
      ),
      semanticLists: first.semanticLists.map((list, i) =>
        addNewMatters(list, retrieved.semanticLists[i]),
      ),
    };
  }

  return result;
};

export async function searchHybridActivities(
  ctx: UserMemoryQueryContext,
  params: {
    embeddings: number[][];
    lexicalSearch: boolean;
    params: SearchMemoryParams;
    queries: string[];
  },
) {
  const limit = ctx.getSearchOverfetchLimit('activities', params.params);
  if (limit <= 0) return [];

  const semanticEmbedding = combineEmbeddings(params.embeddings);
  const retrievalQuery = buildRetrievalQuery(params.queries);
  const retrieve = async (window: number): Promise<ActivityLists> => ({
    semanticLists:
      semanticEmbedding &&
      ctx.shouldRunSemanticSearch(params.queries.length, params.embeddings.length)
        ? [await ctx.searchActivitiesSemantic(semanticEmbedding, window, params.params)]
        : [],
    lexicalLists:
      params.lexicalSearch && (retrievalQuery || ctx.hasSearchFilters(params.params))
        ? await pMap(
            lexicalQueries(params.queries),
            (query) => ctx.searchActivitiesLexical(query, window, params.params),
            { concurrency: LEXICAL_QUERY_CONCURRENCY },
          )
        : [],
  });

  const firstWindow = await retrieve(limit);
  // A search over a period returns every event (see `onePerDossier`), so it needs no refill.
  const { lexicalLists, semanticLists } = params.params.timeRange
    ? firstWindow
    : await refillMatters(firstWindow, {
        limit,
        retrieve,
        wanted: ctx.getSearchLimit('activities', params.params),
      });

  const items = [
    ...new Map(
      [...semanticLists.flat(), ...lexicalLists.flat()].map((item) => [item.id, item]),
    ).values(),
  ];

  return scoreHybridCandidates({
    baseSignals: await ctx.loadBaseSignals(items),
    items,
    lexicalLists,
    queries: fuzzyQueries(params),
    queryParams: params.params,
    semanticLists,
  });
}

export async function searchHybridContexts(
  ctx: UserMemoryQueryContext,
  params: {
    embeddings: number[][];
    lexicalSearch: boolean;
    params: SearchMemoryParams;
    queries: string[];
  },
) {
  const limit = ctx.getSearchOverfetchLimit('contexts', params.params);
  if (limit <= 0) return [];

  const semanticEmbedding = combineEmbeddings(params.embeddings);
  const semanticLists =
    semanticEmbedding &&
    ctx.shouldRunSemanticSearch(params.queries.length, params.embeddings.length)
      ? [await ctx.searchContextsSemantic(semanticEmbedding, limit, params.params)]
      : [];
  const retrievalQuery = buildRetrievalQuery(params.queries);
  const lexicalLists =
    params.lexicalSearch && (retrievalQuery || ctx.hasSearchFilters(params.params))
      ? await pMap(
          lexicalQueries(params.queries),
          (query) => ctx.searchContextsLexical(query, limit, params.params),
          { concurrency: LEXICAL_QUERY_CONCURRENCY },
        )
      : [];

  const items = [
    ...new Map(
      [...semanticLists.flat(), ...lexicalLists.flat()].map((item) => [item.id, item]),
    ).values(),
  ];

  return scoreHybridCandidates({
    baseSignals: await ctx.loadBaseSignals(items),
    items,
    lexicalLists,
    queries: fuzzyQueries(params),
    queryParams: params.params,
    semanticLists,
  });
}

export async function searchHybridIdentities(
  ctx: UserMemoryQueryContext,
  params: {
    embeddings: number[][];
    lexicalSearch: boolean;
    params: SearchMemoryParams;
    queries: string[];
  },
) {
  const limit = ctx.getSearchOverfetchLimit('identities', params.params);
  if (limit <= 0) return [];

  const semanticEmbedding = combineEmbeddings(params.embeddings);
  const semanticLists =
    semanticEmbedding &&
    ctx.shouldRunSemanticSearch(params.queries.length, params.embeddings.length)
      ? [await ctx.searchIdentitiesSemantic(semanticEmbedding, limit, params.params)]
      : [];
  const retrievalQuery = buildRetrievalQuery(params.queries);
  const lexicalLists =
    params.lexicalSearch && (retrievalQuery || ctx.hasSearchFilters(params.params))
      ? await pMap(
          lexicalQueries(params.queries),
          (query) => ctx.searchIdentitiesLexical(query, limit, params.params),
          { concurrency: LEXICAL_QUERY_CONCURRENCY },
        )
      : [];

  const items = [
    ...new Map(
      [...semanticLists.flat(), ...lexicalLists.flat()].map((item) => [item.id, item]),
    ).values(),
  ];

  return scoreHybridCandidates({
    baseSignals: await ctx.loadBaseSignals(items),
    items,
    lexicalLists,
    queries: fuzzyQueries(params),
    queryParams: params.params,
    semanticLists,
  });
}

export async function searchHybridPreferences(
  ctx: UserMemoryQueryContext,
  params: {
    embeddings: number[][];
    lexicalSearch: boolean;
    params: SearchMemoryParams;
    queries: string[];
  },
) {
  const limit = ctx.getSearchOverfetchLimit('preferences', params.params);
  if (limit <= 0) return [];

  const semanticEmbedding = combineEmbeddings(params.embeddings);
  const semanticLists =
    semanticEmbedding &&
    ctx.shouldRunSemanticSearch(params.queries.length, params.embeddings.length)
      ? [await ctx.searchPreferencesSemantic(semanticEmbedding, limit, params.params)]
      : [];
  const retrievalQuery = buildRetrievalQuery(params.queries);
  const lexicalLists =
    params.lexicalSearch && (retrievalQuery || ctx.hasSearchFilters(params.params))
      ? await pMap(
          lexicalQueries(params.queries),
          (query) => ctx.searchPreferencesLexical(query, limit, params.params),
          { concurrency: LEXICAL_QUERY_CONCURRENCY },
        )
      : [];

  const items = [
    ...new Map(
      [...semanticLists.flat(), ...lexicalLists.flat()].map((item) => [item.id, item]),
    ).values(),
  ];

  return scoreHybridCandidates({
    baseSignals: await ctx.loadBaseSignals(items),
    items,
    lexicalLists,
    queries: fuzzyQueries(params),
    queryParams: params.params,
    semanticLists,
  });
}
