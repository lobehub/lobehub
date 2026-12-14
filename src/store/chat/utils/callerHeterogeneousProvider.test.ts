import { describe, expect, it } from 'vitest';

import { resolveCallerHeterogeneousProvider } from './callerHeterogeneousProvider';

const shared = { effort: 'high' as const, model: 'opus', type: 'claude-code' as const };
const agent = { visibility: 'public' as const, workspaceId: 'ws_1' };
const memberOverride = { model: 'sonnet', provider: 'claude-code' };

describe('resolveCallerHeterogeneousProvider', () => {
  it("applies a member's own model on a shared Workspace Agent", () => {
    expect(
      resolveCallerHeterogeneousProvider({
        agencyConfig: { heterogeneousProvider: shared },
        agent,
        canManage: false,
        memberOverride,
      }),
    ).toMatchObject({ effort: 'high', model: 'sonnet' });
  });

  it('keeps the shared model for a manager (author or admin)', () => {
    expect(
      resolveCallerHeterogeneousProvider({
        agencyConfig: { heterogeneousProvider: shared },
        agent,
        canManage: true,
        memberOverride,
      }),
    ).toBe(shared);
  });

  it('keeps the shared model when the Agent fixes it', () => {
    expect(
      resolveCallerHeterogeneousProvider({
        agencyConfig: { heterogeneousProvider: shared, modelSelectionPolicy: 'fixed' },
        agent,
        canManage: false,
        memberOverride,
      }),
    ).toBe(shared);
  });

  it('returns nothing for a native Agent', () => {
    expect(resolveCallerHeterogeneousProvider({ canManage: false })).toBeUndefined();
  });
});
