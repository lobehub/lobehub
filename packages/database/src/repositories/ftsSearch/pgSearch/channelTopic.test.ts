// @vitest-environment node
import { describe } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { describeFtsSearchChannelTopicBehavior } from '../__tests__/channelTopicBehavior';
import { FtsSearchRepo } from '../index';
import { PgSearchFtsSearchBackend } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

// BM25 retrieval requires the pg_search extension (ParadeDB), not available in PGlite.
describe.skipIf(process.env.TEST_SERVER_DB !== '1')(
  'FtsSearchRepo channel topic visibility (pg_search)',
  () => {
    describeFtsSearchChannelTopicBehavior({
      createRepo: (db, userId, workspaceId, callerAgentVisibility) =>
        new FtsSearchRepo(db, userId, workspaceId, callerAgentVisibility, {
          backend: new PgSearchFtsSearchBackend(db, { callerAgentVisibility, userId, workspaceId }),
        }),
      db: serverDB,
    });
  },
);
