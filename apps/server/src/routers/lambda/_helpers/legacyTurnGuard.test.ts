import { describe, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { assertLegacyNewTopic, assertLegacyTopic, legacyRunsAgent } from './legacyTurnGuard';

describe('legacy send guard before persistence', () => {
  useGoDeployment();
  const ids = { agentId: 'a', topicId: 't', userMessageId: 'm' };
  const refused = {
    code: 'PRECONDITION_FAILED',
    cause: { data: { ...ids, code: 'GATEWAY_REQUIRED', engine: 'go-v1', writeAccepted: false } },
  };

  it('marks only the exact pending send and never offers a handoff for an unrelated write', () => {
    expect(() => assertLegacyTopic({ harness: 'go-v1' }, ids)).toThrowError(
      expect.objectContaining({ ...refused, cause: expect.objectContaining(refused.cause) }),
    );
    for (const pending of [
      undefined,
      { agentId: 'a' },
      { ...ids, userMessageId: undefined },
      { ...ids, topicId: '' },
    ]) {
      expect(() => assertLegacyTopic({ harness: 'go-v1' }, pending)).toThrowError(
        expect.objectContaining({ code: 'PRECONDITION_FAILED', cause: undefined }),
      );
    }
    expect(() => assertLegacyTopic({}, ids)).not.toThrow();
  });

  it('identifies the minted topic before the first insert when the Agent default changed', async () => {
    const getAgentToolPolicy = vi
      .fn()
      .mockResolvedValue({ chatConfig: { newTopicHarness: 'go-v1' } });
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).rejects.toMatchObject(
      refused,
    );
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      cause: undefined,
    });
    getAgentToolPolicy.mockResolvedValue({});
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
  });

  it('reads no agent where the Go engine is not deployed', async () => {
    vi.unstubAllEnvs();
    const getAgentToolPolicy = vi.fn();
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
    expect(getAgentToolPolicy).not.toHaveBeenCalled();
  });

  it('lets an external agent write, whatever its default and its topic say', async () => {
    const chatConfig = { newTopicHarness: 'go-v1' };
    for (const agent of [
      { agencyConfig: { heterogeneousProvider: { type: 'claude-code' } }, chatConfig },
      { chatConfig, model: 'codex' },
    ]) {
      const getAgentToolPolicy = vi.fn().mockResolvedValue(agent);
      await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
      expect(await legacyRunsAgent({ getAgentToolPolicy }, 'a')).toBe(true);
    }
    const getAgentToolPolicy = vi.fn().mockResolvedValue({ chatConfig, model: 'gpt-5' });
    expect(await legacyRunsAgent({ getAgentToolPolicy }, 'a')).toBe(false);
    expect(await legacyRunsAgent({ getAgentToolPolicy })).toBe(false);
  });
});
