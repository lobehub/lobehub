import { beforeEach, describe, expect, it } from 'vitest';

import { agents } from '../../../schemas/agent';
import { users } from '../../../schemas/user';
import type { FtsSearchProductBehaviorOptions } from './productSearchBehavior';
import { userId } from './productSearchBehavior';

/**
 * Agents are listed by their personal `name` ahead of the role `title`, so search must find an
 * agent by that name and return it for the row's label.
 */
export const describeFtsSearchAgentNameBehavior = ({
  createRepo,
  db,
}: FtsSearchProductBehaviorOptions) => {
  describe('search - agent display name', () => {
    beforeEach(async () => {
      await db.delete(users);
      await db.insert(users).values({ id: userId });
      await db.insert(agents).values([
        { name: 'Pythia', slug: 'python-dev', title: 'Python Developer', userId },
        { slug: 'react-helper', title: 'React Helper', userId },
      ]);
    });

    it('finds an agent by its display name and returns the name', async () => {
      const results = await createRepo(db, userId).search({ query: 'Pythia', type: 'agent' });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        name: 'Pythia',
        title: 'Python Developer',
        type: 'agent',
      });
    });
  });
};
