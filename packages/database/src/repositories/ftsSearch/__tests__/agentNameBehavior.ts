import { beforeEach, describe, expect, it } from 'vitest';

import { agents } from '../../../schemas/agent';
import { users } from '../../../schemas/user';
import type { FtsSearchProductBehaviorOptions } from './productSearchBehavior';
import { otherUserId, userId } from './productSearchBehavior';

/**
 * Agents are shown by their personal `name` ahead of the role `title`, so search must match
 * `name`, keep results scoped to the caller, and return the resolved display label in `title`.
 */
export const describeFtsSearchAgentNameBehavior = ({
  createRepo,
  db,
}: FtsSearchProductBehaviorOptions) => {
  describe('search - agent display name', () => {
    beforeEach(async () => {
      await db.delete(users);
      await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
      await db.insert(agents).values([
        // Explicit unrelated slugs prevent randomSlug(3) collisions and ensure matches come from name/title/description.
        { name: 'Garden Planner', slug: 'agent-1', userId },
        { name: 'Garden Planner', slug: 'agent-2', userId: otherUserId },
        { name: 'Kitchen Helper', slug: 'agent-3', title: 'Chef', userId },
        { name: '  ', slug: 'agent-4', title: 'Baker', userId },
        { description: 'Silent helper', slug: 'agent-5', userId },
      ]);
    });

    it('finds name-only agents within the user scope', async () => {
      const results = await createRepo(db, userId).search({ query: 'garden', type: 'agent' });

      expect(results.map((item) => item.title)).toEqual(['Garden Planner']);
    });

    it('returns the display name for both name and role matches', async () => {
      const repo = createRepo(db, userId);

      const byName = await repo.search({ query: 'Kitchen', type: 'agent' });
      expect(byName.map((item) => item.title)).toEqual(['Kitchen Helper']);

      const byRole = await repo.search({ query: 'Chef', type: 'agent' });
      expect(byRole.map((item) => item.title)).toEqual(['Kitchen Helper']);
    });

    it('falls back to title when name is blank and empty title when both are missing', async () => {
      const repo = createRepo(db, userId);

      const byTitle = await repo.search({ query: 'Baker', type: 'agent' });
      expect(byTitle.map((item) => item.title)).toEqual(['Baker']);

      const byDescription = await repo.search({ query: 'Silent', type: 'agent' });
      expect(byDescription.map((item) => item.title)).toEqual(['']);
    });
  });
};
