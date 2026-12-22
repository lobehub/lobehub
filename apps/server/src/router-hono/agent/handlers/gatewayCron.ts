import type { Context } from 'hono';

import { GatewayService } from '@/server/services/gateway';

export async function gatewayCron(c: Context): Promise<Response> {
  // `useMessageGateway` is the whole guard: it already requires the kill switch plus a configured
  // owning host. Re-checking MESSAGE_GATEWAY_URL here would skip a node-only deployment, whose
  // connections would then never be reconciled.
  const service = new GatewayService();
  if (!service.useMessageGateway) return c.json({ ensureRunning: false });

  await service.ensureRunning();
  return c.json({ ensureRunning: true });
}
