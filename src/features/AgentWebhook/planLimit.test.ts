import { describe, expect, it, vi } from 'vitest';

import { planLimitTitle, readPlanLimit } from './planLimit';

vi.mock('@/libs/swr', () => ({ useClientDataSWR: vi.fn() }));
vi.mock('@/services/inboundWebhook', () => ({ inboundWebhookService: {} }));

describe('readPlanLimit', () => {
  it('reads the limit a refused creation carries', () => {
    const errorData = { code: 'plan_limit_reached', limit: 3, scope: 'user' };
    expect(readPlanLimit({ data: { code: 'FORBIDDEN', errorData } })).toEqual(errorData);
  });

  it.each([
    undefined,
    new Error('Network error'),
    { data: { code: 'FORBIDDEN' } },
    { data: { code: 'FORBIDDEN', errorData: { code: 'OwnDeviceLimitReached', limit: 3 } } },
  ])('leaves any other failure alone', (error) => {
    expect(readPlanLimit(error)).toBeUndefined();
  });
});

describe('planLimitTitle', () => {
  it.each([
    [{ code: 'plan_unavailable', limit: 0, scope: 'workspace' }, 'webhook.planLimit.unavailable'],
    [{ code: 'plan_limit_reached', limit: 3, scope: 'user' }, 'webhook.planLimit.userReached 3'],
    [
      { code: 'plan_limit_reached', limit: 9, scope: 'workspace' },
      'webhook.planLimit.workspaceReached 9',
    ],
  ] as const)('names the limit that stands in the way: %o', (planLimit, title) => {
    const t = (key: string, options?: { limit: string }) =>
      [key, options?.limit].filter(Boolean).join(' ');
    expect(planLimitTitle(t as never, planLimit)).toBe(title);
  });
});
