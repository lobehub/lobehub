// import env
// mock indexedDB to test with dexie
// refs: https://github.com/dumbmatter/fakeIndexedDB#dexie-and-other-indexeddb-api-wrappers
import 'fake-indexeddb/auto';

import * as dotenv from 'dotenv';
import { afterEach, vi } from 'vitest';

dotenv.config();

// The files of a worker share one process (`isolate: false`). A test that fails before it restores
// the clock would leave every later file running on its fake date.
afterEach(() => {
  vi.useRealTimers();
});

// Server-DB mode runs the files of each worker in one shared database, one
// after another, in an order that depends on the worker count. A project now
// always has an environment, and `environments.user_id` / `workspace_id` are
// `restrict`: one environment a file leaves behind blocks the next file's
// `delete(users)` and cascades into hundreds of failures far from the file that
// left it. `agent_operations.user_id` has no foreign key at all, so a file's
// operations outlive its users and collide with a later file reusing an id
// (`op-done`). So each file ends with neither in the database, whatever its own
// cleanup did.
if (process.env.TEST_SERVER_DB === '1') {
  const { afterAll } = await import('vitest');

  afterAll(async () => {
    const { getOpenedTestServerDB } = await import('../src/core/getTestDB');
    // A file that never touched the database left nothing behind. Opening it here would create
    // and migrate the worker's database inside this hook's timeout when the file runs first.
    const db = getOpenedTestServerDB();
    if (!db) return;

    const { agentOperations, environmentInstances, environments, projectEnvironments } =
      await import('../src/schemas');

    await db.delete(projectEnvironments);
    await db.delete(environmentInstances);
    await db.delete(environments);
    // References to operations are `set null` or `cascade`.
    await db.delete(agentOperations);
  });
}
