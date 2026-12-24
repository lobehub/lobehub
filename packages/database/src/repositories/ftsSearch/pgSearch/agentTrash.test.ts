// @vitest-environment node
import { describe } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { describeFtsSearchAgentTrashBehavior } from '../__tests__/agentTrashBehavior';
import { FtsSearchRepo } from '../index';
import { PgSearchFtsSearchBackend } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

// BM25 retrieval requires the pg_search extension (ParadeDB), not available in PGlite.
describe.skipIf(process.env.TEST_SERVER_DB !== '1')('FtsSearchRepo agent trash (pg_search)', () => {
  describeFtsSearchAgentTrashBehavior({
    createRepo: (db, userId, workspaceId) =>
      new FtsSearchRepo(db, userId, workspaceId, undefined, {
        backend: new PgSearchFtsSearchBackend(db, { userId, workspaceId }),
      }),
    db: serverDB,
  });
});
