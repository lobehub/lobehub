import { describe, expect, it } from 'vitest';

import { buildInboxInvite } from './invite';

describe('buildInboxInvite', () => {
  it('tells the agent its key and both calls on its own inbox', () => {
    const text = buildInboxInvite({
      endpoint: 'https://app.lobehub.com/api/v1/agent/inbox/',
      expiresAt: '2027-01-04T00:00:00.000Z',
      key: 'lb-secret',
      name: 'Dots',
    });

    expect(text).toContain('"Dots"');
    expect(text).toContain('Authorization: Bearer <key>`): lb-secret');
    expect(text).toContain('GET https://app.lobehub.com/api/v1/agent/inbox/runs');
    expect(text).toContain('POST https://app.lobehub.com/api/v1/agent/inbox/runs/<id>/reply');
    expect(text).toContain('POST https://app.lobehub.com/api/v1/agent/inbox/runs/<id>/typing');
    expect(text).toContain('POST https://app.lobehub.com/api/v1/agent/inbox/runs/<id>/decline');
    expect(text).toContain('It expires on 2027-01-04.');
  });

  it('leaves out the expiry when the key has none', () => {
    const text = buildInboxInvite({
      endpoint: 'https://x/api/v1/agent/inbox',
      key: 'k',
      name: 'A',
    });

    expect(text).not.toContain('expires');
  });
});
