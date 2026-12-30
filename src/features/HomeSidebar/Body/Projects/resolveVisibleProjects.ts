interface ProjectRef {
  id: string;
  slug?: string | null;
}

interface VisibleProjects<T> {
  /** Projects folded away; 0 when everything shows. */
  hiddenCount: number;
  /** Whether the list is long enough to offer the show-all / show-less toggle. */
  overflows: boolean;
  visible: T[];
}

/**
 * The projects the sidebar section shows: the first `limit` unless the member
 * expanded it. The open project stays visible even when it sorts past the
 * limit, so the row it is on never disappears from under them.
 */
export const resolveVisibleProjects = <T extends ProjectRef>(
  projects: T[],
  { activeRef, expanded, limit }: { activeRef?: string; expanded: boolean; limit: number },
): VisibleProjects<T> => {
  const overflows = projects.length > limit;
  if (!overflows || expanded) return { hiddenCount: 0, overflows, visible: projects };

  const visible = projects.slice(0, limit);
  const active = activeRef
    ? projects.slice(limit).find((p) => p.slug === activeRef || p.id === activeRef)
    : undefined;
  if (active) visible.push(active);

  return { hiddenCount: projects.length - visible.length, overflows, visible };
};
