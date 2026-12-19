import { once } from 'node:events';
import { createServer } from 'node:http';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';

import {
  CapabilitiesRequestSchema,
  CapabilitiesResponseSchema,
} from '@/server/modules/AgentLoop/proto/control_pb';

import { negotiate, requireFeatures } from './capabilities';
import { baseFeatures, protocol } from './plan';

describe('host to worker negotiation', () => {
  it('authenticates a real Connect probe, coalesces it and refuses missing or incompatible capabilities', async () => {
    let count = 0;
    let mode = 'ok';
    const serviceToken = 's'.repeat(32);
    const server = createServer(async (req, res) => {
      count++;
      if (
        req.headers.authorization !== 'Bearer ' + serviceToken ||
        req.url !== '/lobehub.loop.v1.ViewService/Capabilities'
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(Buffer.from(chunk));
      const input = fromBinary(CapabilitiesRequestSchema, Buffer.concat(body));
      res.writeHead(200, { 'Content-Type': 'application/proto' });
      res.end(
        toBinary(
          CapabilitiesResponseSchema,
          create(CapabilitiesResponseSchema, {
            protocol: mode === 'old' ? 'v0' : input.protocol,
            version: 1n,
            supported: mode === 'missing' ? ['turn.v1'] : input.required,
          }),
        ),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No test port');
      const deployment = {
        LOOP_WORKER_URL: 'http://127.0.0.1:' + address.port,
        LOOP_SERVICE_TOKEN: serviceToken,
        LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
        LOOP_GATEWAY_URL: 'http://127.0.0.1:1',
        LOOP_DEPLOYMENT_ID: 'test',
        LOOP_ENABLED_USERS: ['user'],
        LOOP_ENABLED_AGENTS: ['agent'],
      };
      const [first, second] = await Promise.all([negotiate(deployment), negotiate(deployment)]);
      expect(first).toEqual(baseFeatures);
      expect(first).toBe(second);
      expect(count).toBe(1);
      expect(() => requireFeatures(first, ['visitor.v1'])).toThrow();
      await expect(
        negotiate({ ...deployment, LOOP_SERVICE_TOKEN: 'z'.repeat(32) }),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      mode = 'old';
      const upgraded = { ...deployment, LOOP_DEPLOYMENT_ID: 'next' };
      await expect(negotiate(upgraded)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      mode = 'missing';
      await expect(negotiate(upgraded)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      mode = 'ok';
      expect(await negotiate(upgraded)).toEqual(baseFeatures);
      expect(count).toBe(5);
      expect(protocol).toBe('lobehub.loop.v1');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
