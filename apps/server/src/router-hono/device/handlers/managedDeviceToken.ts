import type { Context } from 'hono';
import { z } from 'zod';

import {
  exchangeManagedDeviceToken,
  managedDeviceProvider,
  type ManagedDeviceReportedInfo,
} from '@/business/server/managedDevice';

const requestSchema = z.object({
  architecture: z.string().trim().min(1).max(20).optional(),
  // Same bound as `devices.device_id`.
  deviceId: z.string().trim().min(1).max(64),
  hostname: z.string().trim().min(1).max(255).optional(),
  metadata: z
    .record(z.string().max(64), z.string().max(200))
    .refine((m) => Object.keys(m).length <= 20, 'metadata supports at most 20 keys')
    .optional(),
  platform: z.string().trim().min(1).max(20).optional(),
  secret: z.string().min(1).max(1024),
});

export const NO_STORE = { 'Cache-Control': 'no-store' };

const extractDeviceInfo = (
  data: z.infer<typeof requestSchema>,
): ManagedDeviceReportedInfo | undefined => {
  const info: ManagedDeviceReportedInfo = {
    ...(data.architecture && { architecture: data.architecture }),
    ...(data.hostname && { hostname: data.hostname }),
    ...(data.metadata && Object.keys(data.metadata).length > 0 && { metadata: data.metadata }),
    ...(data.platform && { platform: data.platform }),
  };
  return Object.keys(info).length > 0 ? info : undefined;
};

/**
 * POST /api/device/managed/token — a managed cloud device trades its device id
 * and secret for a short-lived device-gateway token, optionally reporting its
 * machine identity fields (`architecture`, `hostname`, `platform`, `metadata`).
 *
 * Body `{ deviceId, secret, ... }` → 200 `{ token, expiresAt }`; 400 on a malformed
 * body; 401 when the credentials do not match; 404 when this deployment does
 * not offer managed devices.
 */
export async function managedDeviceToken(c: Context): Promise<Response> {
  if (!(await managedDeviceProvider.isAvailable())) {
    return c.json({ error: 'Not found' }, 404, NO_STORE);
  }

  const body = await c.req.json().catch(() => undefined);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400, NO_STORE);
  }

  try {
    const deviceInfo = extractDeviceInfo(parsed.data);
    const result = await exchangeManagedDeviceToken({
      deviceId: parsed.data.deviceId,
      ...(deviceInfo && { deviceInfo }),
      secret: parsed.data.secret,
    });

    switch (result.status) {
      case 'issued': {
        return c.json({ expiresAt: result.expiresAt, token: result.token }, 200, NO_STORE);
      }
      case 'invalid-credentials': {
        return c.json({ error: 'Invalid device credentials' }, 401, NO_STORE);
      }
      case 'unavailable': {
        return c.json({ error: 'Not found' }, 404, NO_STORE);
      }
    }
  } catch (error) {
    console.error('[managedDeviceToken] Failed to exchange managed device token:', error);
    return c.json({ error: 'Failed to issue token' }, 500, NO_STORE);
  }
}
