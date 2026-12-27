// @vitest-environment node
import { describe } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { describeFtsSearchAutomatedPromptBehavior } from '../__tests__/automatedPromptBehavior';
import { FtsSearchRepo } from '../index';
import { PgLikeFtsSearchBackend } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

describe('FtsSearchRepo automated prompt filtering (pg_like)', () => {
  describeFtsSearchAutomatedPromptBehavior({
    createRepo: (db, userId) =>
      new FtsSearchRepo(db, userId, undefined, undefined, {
        backend: new PgLikeFtsSearchBackend(db, { userId }),
      }),
    db: serverDB,
  });
});
