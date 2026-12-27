import type { ArtboardPhase } from '@lobechat/types';

/** The fields of a Docs artboard list row the filters read. */
export interface ArtboardListFilterable {
  description: string | null;
  phase: ArtboardPhase;
  projectId: string | null;
  projectName: string | null;
  publishedUrl: string | null;
  title: string;
}

export const NO_PROJECT = '__none__';

export type ArtboardVisibility = 'private' | 'shared';

export interface ArtboardListFilters {
  phase?: ArtboardPhase;
  /** A project id, or NO_PROJECT for boards outside any project. */
  project?: string;
  query: string;
  visibility?: ArtboardVisibility;
}

export const visibilityOf = (item: Pick<ArtboardListFilterable, 'publishedUrl'>) =>
  item.publishedUrl ? 'shared' : 'private';

const projectKey = (item: ArtboardListFilterable) => item.projectId ?? NO_PROJECT;

const matchesQuery = (item: ArtboardListFilterable, query: string) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    item.title.toLowerCase().includes(needle) || !!item.description?.toLowerCase().includes(needle)
  );
};

export const filterArtboards = <T extends ArtboardListFilterable>(
  items: T[],
  filters: ArtboardListFilters,
): T[] =>
  items.filter(
    (item) =>
      (!filters.project || projectKey(item) === filters.project) &&
      (!filters.phase || item.phase === filters.phase) &&
      (!filters.visibility || visibilityOf(item) === filters.visibility) &&
      matchesQuery(item, filters.query),
  );

export interface ProjectFacet {
  count: number;
  /** A project id, or NO_PROJECT. */
  key: string;
  name: string | null;
}

export interface ArtboardFacets {
  phase: Record<ArtboardPhase, number>;
  projects: ProjectFacet[];
  visibility: Record<ArtboardVisibility, number>;
}

/** Counts for the filter column, over the loaded boards; boards outside a project come last. */
export const facetArtboards = (items: ArtboardListFilterable[]): ArtboardFacets => {
  const projects = new Map<string, ProjectFacet>();
  const phase: Record<ArtboardPhase, number> = { discuss: 0, finalized: 0 };
  const visibility: Record<ArtboardVisibility, number> = { private: 0, shared: 0 };
  for (const item of items) {
    const key = projectKey(item);
    const facet = projects.get(key) ?? { count: 0, key, name: item.projectName };
    facet.count += 1;
    projects.set(key, facet);
    phase[item.phase] += 1;
    visibility[visibilityOf(item)] += 1;
  }
  const sorted = [...projects.values()].sort((a, b) => {
    if (a.key === NO_PROJECT) return 1;
    if (b.key === NO_PROJECT) return -1;
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
  return { phase, projects: sorted, visibility };
};
