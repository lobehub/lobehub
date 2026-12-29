// One LobeHub Server process for repeat.process.test.ts; never imported by the
// application. It accepts the commands it is told to, and can stop in the
// middle of one.
import { sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import { checkGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

type Stop = 'after-commit' | 'before-commit';
interface Work {
  deploymentId: string;
  params: InternalExecAgentParams;
  stopAt?: Stop;
  userId: string;
}
let stopAt: Stop | undefined;
const { deployment, problems } = checkGoAgentRuntimeDeployment(process.env);
if (!deployment) throw new Error(`There is no Go engine: ${problems.join(', ')}`);
const db = await getServerDB();
/** Tells the test and waits for its signal, without giving anything back. */
const stop = () => {
  process.send!({ stopped: stopAt });
  return new Promise<never>(() => {});
};

const transaction = db.transaction.bind(db);
db.transaction = (async (work: any, config: any) => {
  let accepts = false;
  const result = await transaction(async (tx) => {
    const done = await work(tx);
    // The rows of the turn are written, and only this connection sees them.
    accepts = !!done?.operation && !!done.source;
    if (accepts && stopAt === 'before-commit') await stop();
    return done;
  }, config);
  if (accepts && stopAt === 'after-commit') await stop();
  return result;
}) as typeof db.transaction;

await db.execute(sql`select 1`);
process.on('message', async (work: Work) => {
  stopAt = work.stopAt;
  // Shares no store with the others, like a Redis that lost what it had.
  process.env.AGENT_RUNTIME_DEPLOYMENT_ID = work.deploymentId;
  const answer = await new AiAgentService(db, work.userId).execAgent(work.params).then(
    ({ operationId, topicId }) => ({ operationId, topicId }),
    (error) => ({ error: String(error?.stack ?? error) }),
  );
  process.send!(answer);
});
process.send!({ ready: true });
