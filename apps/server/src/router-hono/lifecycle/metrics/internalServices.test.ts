import { Registry } from '@prometheus-io/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { countInternalRequest } from '../../../utils/internalRequests';
import { installInternalServiceMetrics } from './internalServices';

const opened = vi.hoisted(() => ({
  tls: undefined as { notAfter: number; reloadFailures: number } | undefined,
}));
vi.mock('@/libs/internalTls', () => ({ internalTls: () => opened.tls }));

describe('the metrics of internal services', () => {
  beforeEach(() => {
    opened.tls = undefined;
  });

  it('count requests by who sent them, and never repeat an unknown path', async () => {
    const registry = new Registry();
    const uninstall = installInternalServiceMetrics([registry]);
    const method = 'lobehub.oidc.v1.HostService/ResolveAccount';
    countInternalRequest({ accepted: true, caller: 'oidc', method, transport: 'token' });
    countInternalRequest({ accepted: false, caller: 'market', method, transport: 'mtls' });
    countInternalRequest({ accepted: false, transport: 'mtls' });
    uninstall();
    countInternalRequest({ accepted: true, caller: 'oidc', method, transport: 'token' });

    const metrics = await registry.metrics();
    for (const line of [
      `{caller="oidc",method="${method}",outcome="accepted",transport="token"} 1`,
      `{caller="market",method="${method}",outcome="refused",transport="mtls"} 1`,
      '{caller="",method="unknown",outcome="refused",transport="mtls"} 1',
    ])
      expect(metrics).toContain(`lobehub_internal_requests_total${line}`);
    expect(metrics).not.toContain('lobehub_internal_tls');
  });

  it('tell of the certificate in use, not of the one at the start', async () => {
    opened.tls = { notAfter: 1_800_000_000_000, reloadFailures: 0 };
    const registry = new Registry();
    const uninstall = installInternalServiceMetrics([registry]);

    expect(await registry.metrics()).toContain('lobehub_internal_tls_reload_failures_total 0');
    Object.assign(opened.tls, { notAfter: 1_900_000_000_000, reloadFailures: 2 });
    for (let scrape = 0; scrape < 2; scrape++) {
      const metrics = await registry.metrics();
      expect(metrics).toContain('lobehub_internal_tls_not_after_seconds 1900000000');
      expect(metrics).toContain('lobehub_internal_tls_reload_failures_total 2');
    }
    uninstall();
  });
});
