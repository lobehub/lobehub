import { TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';

import { isMissingPurgeNotice } from './isMissingPurgeNotice';

const missing = 'No procedure found on path "subscription.agentShareTip.getPurgeForfeit"';
const failure = (message: string, code: string) =>
  new TRPCClientError(message, { result: { error: { data: { code } } } } as any);

describe('isMissingPurgeNotice', () => {
  it('recognizes a server without the purge notice procedure', () => {
    expect(isMissingPurgeNotice(failure(missing, 'NOT_FOUND'))).toBe(true);
  });

  it('keeps resource, permission and transport errors blocking', () => {
    expect(isMissingPurgeNotice(failure('Missing agent', 'NOT_FOUND'))).toBe(false);
    expect(isMissingPurgeNotice(failure(missing, 'FORBIDDEN'))).toBe(false);
    expect(isMissingPurgeNotice(new Error(missing))).toBe(false);
  });
});
