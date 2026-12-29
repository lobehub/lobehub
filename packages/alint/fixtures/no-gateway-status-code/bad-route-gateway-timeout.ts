// Fixture: a route handler answers 504 when the pricing upstream is slow.
import { ChatErrorType } from '@lobechat/types';

import { createErrorResponse } from '@/utils/errorResponse';

const TIMEOUT_MS = 10_000;

export const GET = async (req: Request) => {
  const url = new URL(req.url).searchParams.get('url');
  if (!url) return Response.json({ error: 'url is required' }, { status: 400 });

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      // alint-expect
      return createErrorResponse(ChatErrorType.BadGateway, { message: res.statusText });
    }
    return Response.json(await res.json());
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') {
      // alint-expect
      return Response.json({ error: 'Pricing upstream timed out' }, { status: 504 });
    }
    throw error;
  }
};
