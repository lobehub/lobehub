// @vitest-environment node
import { generateKeyPairSync, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sendApnsAlert } from '../apns';

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('node:http2', () => ({ connect, default: { connect } }));

const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const config = {
  keyId: 'KEY',
  privateKey: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  teamId: 'TEAM',
};
const alert = {
  environment: 'sandbox',
  payload: { aps: {} },
  token: 'abcd',
  topic: 'com.lobehub.lobot',
} as const;

/** Answer the next request with `status` and `body`. */
const respond = (status: number, body = '') => {
  const request = Object.assign(new EventEmitter(), {
    end: vi.fn(() => {
      request.emit('response', { ':status': status });
      if (body) request.emit('data', body);
      request.emit('end');
    }),
    setEncoding: vi.fn(),
    setTimeout: vi.fn(),
  });
  const client = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    request: vi.fn((_headers: Record<string, string>) => request),
  });
  connect.mockReturnValueOnce(client);
  return client;
};

describe('sendApnsAlert', () => {
  beforeEach(() => connect.mockReset());

  it('signs the request and sends it to the gateway of the environment', async () => {
    const client = respond(200);

    await expect(sendApnsAlert(config, alert)).resolves.toEqual({ deadToken: false, ok: true });

    expect(connect).toHaveBeenCalledWith('https://api.sandbox.push.apple.com');
    const headers = client.request.mock.calls[0][0];
    expect(headers).toMatchObject({
      ':path': '/3/device/abcd',
      'apns-push-type': 'alert',
      'apns-topic': 'com.lobehub.lobot',
    });
    const [header, claims, signature] = headers.authorization.replace('bearer ', '').split('.');
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { dsaEncoding: 'ieee-p1363', key: keys.publicKey },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
    expect(client.destroy).toHaveBeenCalled();
  });

  it('leaves the expiration to APNs unless one is given', async () => {
    const client = respond(200);
    await sendApnsAlert(config, alert);
    expect(client.request.mock.calls[0][0]).not.toHaveProperty('apns-expiration');
  });

  it('sends a VoIP push that is not kept for later', async () => {
    const client = respond(200);
    await sendApnsAlert(config, {
      ...alert,
      expiration: 0,
      pushType: 'voip',
      topic: 'com.lobehub.lobot.voip',
    });
    expect(client.request.mock.calls[0][0]).toMatchObject({
      'apns-expiration': '0',
      'apns-priority': '10',
      'apns-push-type': 'voip',
      'apns-topic': 'com.lobehub.lobot.voip',
    });
  });

  it.each([
    ['Unregistered', 410, true],
    ['BadDeviceToken', 400, true],
    ['TooManyRequests', 429, false],
  ])('reports %s', async (reason, status, deadToken) => {
    respond(status, JSON.stringify({ reason }));

    await expect(sendApnsAlert(config, alert)).resolves.toEqual({ deadToken, ok: false, reason });
  });

  it('resolves as failed when the connection breaks', async () => {
    const client = respond(200);
    client.request.mockImplementationOnce(() => {
      queueMicrotask(() => client.emit('error', new Error('reset')));
      return Object.assign(new EventEmitter(), {
        end: vi.fn(),
        setEncoding: vi.fn(),
        setTimeout: vi.fn(),
      }) as any;
    });

    await expect(sendApnsAlert(config, alert)).resolves.toEqual({
      deadToken: false,
      ok: false,
      reason: 'transport',
    });
  });
});
