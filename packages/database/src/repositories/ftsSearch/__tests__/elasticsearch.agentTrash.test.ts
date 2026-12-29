// @vitest-environment node
import { asc } from 'drizzle-orm';

import { getTestDB } from '../../../core/getTestDB';
import { documents } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ElasticsearchFtsSearchBackend } from '../elasticsearch';
import { FtsSearchRepo } from '../index';
import { describeFtsSearchAgentTrashBehavior } from './agentTrashBehavior';

const db: LobeChatDatabase = await getTestDB();

// The index is not told about the trash: it returns every document, ranked by id.
const client = {
  search: async () => {
    const rows = await db.select({ id: documents.id }).from(documents).orderBy(asc(documents.id));
    return { hits: { hits: rows.map(({ id }, index) => ({ _id: id, _score: 10 - index })) } };
  },
};

describeFtsSearchAgentTrashBehavior({
  createRepo: (database, userId, workspaceId) =>
    new FtsSearchRepo(database, userId, workspaceId, undefined, {
      backend: new ElasticsearchFtsSearchBackend(database, { client, indexNamespace: 'test' }),
    }),
  db,
});
