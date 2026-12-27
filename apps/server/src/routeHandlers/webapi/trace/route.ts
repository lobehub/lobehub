import { TraceClient } from '@/libs/traces';
import { parseUserTraceEvent, recordUserTraceEvent } from '@/libs/traces/userEvent';
import { checkAuth } from '@/server/routeHandlers/middleware/auth';
import { after } from '@/server/utils/scheduleAfterResponse';

export const POST = checkAuth(async (req) => {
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
      await recordUserTraceEvent(traceClient, event);
    } catch (error) {
      console.error('[trace] failed to record user event', error);
    } finally {
      await traceClient.shutdownAsync();
    }
  });

  return new Response(undefined, { status: 201 });
});
