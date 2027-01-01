// @vitest-environment node
import {
  HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
  HETERO_BRAIN_EXEC_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_HAND_PROXY_RUNTIME,
  requiredLocalProxyRuntimesOf,
} from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  checkBrainExecSupport,
  checkHandProxySupport,
  checkLocalProxySupport,
} from '../shareHeteroGate';

const readWith = (supportedAgentRuntimes: string[]) => async () => ({
  clientKinds: ['cli' as const],
  ok: true as const,
  systemInfo: { supportedAgentRuntimes },
});

const egressCredential = {
  provider: 'claude-code' as const,
  secret: {
    egressProxy: { host: '203.0.113.10', port: 1080, protocol: 'socks5' as const },
    expiresAt: '2099-01-01T00:00:00.000Z',
    token: 'tok',
    type: 'claude-oauth-local-proxy' as const,
  },
};

describe('egress proxy capability enforcement in dispatch gates', () => {
  const required = requiredLocalProxyRuntimesOf(egressCredential);

  it('rejects older CLIs missing hetero-brain-egress-proxy-v1 across all three dispatch gates', async () => {
    const legacyReader = readWith([
      HETERO_BRAIN_EXEC_RUNTIME,
      HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
      HETERO_HAND_PROXY_RUNTIME,
    ]);

    await expect(checkLocalProxySupport(legacyReader, required)).resolves.toEqual({
      kind: 'outdated',
    });
    await expect(
      checkBrainExecSupport(legacyReader, { localProxyRuntimes: required }),
    ).resolves.toEqual({ kind: 'outdated' });
    await expect(
      checkHandProxySupport(legacyReader, { localProxyRuntimes: required }),
    ).resolves.toEqual({ kind: 'outdated' });
  });

  it('accepts CLIs advertising both the provider local-proxy runtime and hetero-brain-egress-proxy-v1', async () => {
    const updatedReader = readWith([
      HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
      HETERO_BRAIN_EXEC_RUNTIME,
      HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
      HETERO_HAND_PROXY_RUNTIME,
    ]);

    await expect(checkLocalProxySupport(updatedReader, required)).resolves.toMatchObject({
      kind: 'supported',
    });
    await expect(
      checkBrainExecSupport(updatedReader, { localProxyRuntimes: required }),
    ).resolves.toMatchObject({ kind: 'supported' });
    await expect(
      checkHandProxySupport(updatedReader, { localProxyRuntimes: required }),
    ).resolves.toMatchObject({ kind: 'supported' });
  });
});
