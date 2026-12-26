import { describe, expect, it } from 'vitest';

import { resolveVisibleProjects } from './resolveVisibleProjects';

const projects = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, slug: `s${i}` }));
const ids = (list: { id: string }[]) => list.map((p) => p.id);

describe('resolveVisibleProjects', () => {
  it('shows only the first `limit` projects by default', () => {
    const result = resolveVisibleProjects(projects, { expanded: false, limit: 5 });
    expect(ids(result.visible)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    expect(result.hiddenCount).toBe(3);
    expect(result.overflows).toBe(true);
  });

  it('shows everything once expanded, still offering to fold back', () => {
    const result = resolveVisibleProjects(projects, { expanded: true, limit: 5 });
    expect(result.visible).toHaveLength(8);
    expect(result.hiddenCount).toBe(0);
    expect(result.overflows).toBe(true);
  });

  it('offers no toggle when the list fits', () => {
    const result = resolveVisibleProjects(projects, { expanded: false, limit: 10 });
    expect(result.visible).toHaveLength(8);
    expect(result.overflows).toBe(false);
  });

  it('keeps the open project visible when it sorts past the limit', () => {
    const bySlug = resolveVisibleProjects(projects, { activeRef: 's6', expanded: false, limit: 5 });
    expect(ids(bySlug.visible)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p6']);
    expect(bySlug.hiddenCount).toBe(2);

    const byId = resolveVisibleProjects(projects, { activeRef: 'p7', expanded: false, limit: 5 });
    expect(ids(byId.visible).at(-1)).toBe('p7');
  });

  it('does not duplicate an open project already within the limit', () => {
    const result = resolveVisibleProjects(projects, { activeRef: 's1', expanded: false, limit: 5 });
    expect(result.visible).toHaveLength(5);
  });
});
