import { Counter, Gauge, type Registry } from '@prometheus-io/client';

import { internalTls } from '@/libs/internalTls';

import { observeInternalRequests } from '../../../utils/internalRequests';

/** Who of LobeHub's other services calls, and how long their trust in this one lasts. As in Go. */
export const installInternalServiceMetrics = (registers: Registry[]) => {
  const requests = new Counter({
    help: "Requests of LobeHub's other services, by the way they prove who they are. The caller is empty when nobody knows it.",
    labelNames: ['transport', 'caller', 'method', 'outcome'] as const,
    name: 'lobehub_internal_requests_total',
    registers,
  });
  const tls = internalTls();
  if (tls) {
    new Gauge({
      collect() {
        this.set(tls.notAfter / 1000);
      },
      help: "When the certificate that this process uses for LobeHub's other services expires, as a Unix time.",
      name: 'lobehub_internal_tls_not_after_seconds',
      registers,
    });
    new Counter({
      collect() {
        this.reset();
        this.inc(tls.reloadFailures);
      },
      help: 'Times that the files of the certificate could not be read or used, and the one in memory stayed in use.',
      name: 'lobehub_internal_tls_reload_failures_total',
      registers,
    });
  }
  return observeInternalRequests(({ accepted, caller = '', method = 'unknown', transport }) =>
    requests.inc({ caller, method, outcome: accepted ? 'accepted' : 'refused', transport }),
  );
};
