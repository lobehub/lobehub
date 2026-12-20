import { once } from 'node:events';
import { createServer } from 'node:http';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { and, eq } from 'drizzle-orm';

import { agentLoopOutbox } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { WakeRequestSchema, WakeResponseSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { deliver } from './delivery';

// Run a local Connect receiver and submit the same durable event twice. One
// successful receipt should suppress delivery on the second call.
export async function captureStartDeliveries(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
) {
  const seen: bigint[] = [];
  const server = createServer(async (req, res) => {
    if (
      req.url !== '/lobehub.loop.v1.DispatchService/Wake' ||
      req.headers.authorization !== 'Bearer ' + deployment.LOOP_SERVICE_TOKEN
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(Buffer.from(chunk));
    const wake = fromBinary(WakeRequestSchema, Buffer.concat(body));
    seen.push(wake.routeVersion);
    res.writeHead(200, { 'Content-Type': 'application/proto' });
    res.end(
      toBinary(WakeResponseSchema, create(WakeResponseSchema, { acceptedSeq: wake.acceptedSeq })),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const target = { ...deployment, LOOP_WORKER_URL: 'http://127.0.0.1:' + address.port };
    const [start] = await db
      .select({ eventId: agentLoopOutbox.eventId })
      .from(agentLoopOutbox)
      .where(and(eq(agentLoopOutbox.kind, 'start'), eq(agentLoopOutbox.turnId, turnId)));
    await deliver(db, target, start.eventId);
    await deliver(db, target, start.eventId);
    return seen;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
