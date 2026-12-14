import { after } from 'next/server';

import { checkAuth } from '@/app/(backend)/middleware/auth';
import { TraceClient } from '@/libs/traces';
import { parseUserTraceEvent, recordUserTraceEvent } from '@/libs/traces/userEvent';

export const POST = checkAuth(async (req, { userId }) => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(undefined, { status: 400 });
  }

  const event = parseUserTraceEvent(body);
  if (!event) return new Response(undefined, { status: 400 });

  const traceClient = new TraceClient();
  if (!traceClient.enabled) return new Response(undefined, { status: 201 });

  after(async () => {
    try {
      await recordUserTraceEvent(traceClient, userId, event);
    } catch (error) {
      console.error('[trace] failed to record user event', error);
    } finally {
      await traceClient.shutdownAsync();
    }
  });

  return new Response(undefined, { status: 201 });
});
