// @vitest-environment node
import { describe } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { describeFtsSearchChannelTopicBehavior } from '../__tests__/channelTopicBehavior';
import { FtsSearchRepo } from '../index';
import { PgLikeFtsSearchBackend } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

describe('FtsSearchRepo channel topic visibility (pg_like)', () => {
  describeFtsSearchChannelTopicBehavior({
    createRepo: (db, userId, workspaceId, callerAgentVisibility) =>
      new FtsSearchRepo(db, userId, workspaceId, callerAgentVisibility, {
        backend: new PgLikeFtsSearchBackend(db, { callerAgentVisibility, userId, workspaceId }),
      }),
    db: serverDB,
  });
});
