// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  businessConst: { ENABLE_BUSINESS_FEATURES: true },
}));

vi.mock('@lobechat/business-const', () => mocks.businessConst);

const { assertAgentShareVisitorEnabled } = await import('../agentShareFeatureGate');

describe('assertAgentShareVisitorEnabled', () => {
  beforeEach(() => {
    mocks.businessConst.ENABLE_BUSINESS_FEATURES = true;
  });

  it('rejects on deployments without business features', () => {
    mocks.businessConst.ENABLE_BUSINESS_FEATURES = false;

    expect(() => assertAgentShareVisitorEnabled()).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });

  it('admits every user of a deployment with business features', () => {
    expect(() => assertAgentShareVisitorEnabled()).not.toThrow();
  });
});
