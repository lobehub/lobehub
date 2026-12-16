// Fixture: a Next.js route handler answers 504 when the pricing upstream is slow.
import { ChatErrorType } from '@lobechat/types';
import { NextResponse } from 'next/server';

import { createErrorResponse } from '@/utils/errorResponse';

const TIMEOUT_MS = 10_000;

export const GET = async (req: Request) => {
  const url = new URL(req.url).searchParams.get('url');
  if (!url) return NextResponse.json({ error: 'url is required' }, { status: 400 });

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      // alint-expect
      return createErrorResponse(ChatErrorType.BadGateway, { message: res.statusText });
    }
    return NextResponse.json(await res.json());
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') {
      // alint-expect
      return NextResponse.json({ error: 'Pricing upstream timed out' }, { status: 504 });
    }
    throw error;
  }
};
