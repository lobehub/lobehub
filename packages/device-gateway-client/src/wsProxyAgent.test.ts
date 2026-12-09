import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import {
  createWebSocketProxyAgent,
  HttpConnectProxyAgent,
  resolveWebSocketProxyUrl,
} from './wsProxyAgent';

const derLen = (len: number): Buffer => {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const derTag = (tag: number, content: Buffer): Buffer =>
  Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);

const derSeq = (...items: Buffer[]): Buffer => derTag(0x30, Buffer.concat(items));

function generateSelfSignedCert(): { cert: string; key: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const key = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

  // ecdsa-with-SHA256 OID: 1.2.840.10045.4.3.2
  const sigAlg = derSeq(Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  // CN=127.0.0.1
  const name = derSeq(
    derTag(
      0x31,
      derSeq(Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]), derTag(0x0c, Buffer.from('127.0.0.1'))),
    ),
  );
  const validity = derSeq(
    derTag(0x17, Buffer.from('250101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('350101000000Z', 'ascii')),
  );
  const tbsCert = derSeq(
    Buffer.from([0xa0, 0x03, 0x02, 0x01, 0x02]), // version v3
    Buffer.from([0x02, 0x01, 0x01]), // serialNumber 1
    sigAlg,
    name,
    validity,
    name,
    spki,
  );
  const sig = crypto.sign('sha256', tbsCert, privateKey);
  const certDer = derSeq(tbsCert, sigAlg, derTag(0x03, Buffer.concat([Buffer.from([0x00]), sig])));
  const b64 = certDer.toString('base64').replace(/.{1,64}/g, '$&\n');
  const cert = `-----BEGIN CERTIFICATE-----\n${b64}-----END CERTIFICATE-----\n`;
  return { cert, key };
}

describe('resolveWebSocketProxyUrl / createWebSocketProxyAgent', () => {
  it('returns undefined when no proxy env vars are set', () => {
    expect(resolveWebSocketProxyUrl('wss://device-gateway.lobehub.com/ws', {})).toBeUndefined();
    expect(createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {})).toBeUndefined();
  });

  it('uses HTTPS_PROXY / https_proxy for wss:// URLs', () => {
    const upper = createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
      HTTPS_PROXY: 'http://proxy.internal:3128',
    });
    expect(upper).toBeInstanceOf(HttpConnectProxyAgent);
    expect((upper as HttpConnectProxyAgent).proxyUrl.toString()).toBe('http://proxy.internal:3128/');
    expect((upper as HttpConnectProxyAgent).secureEndpoint).toBe(true);

    const lower = createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
      https_proxy: 'http://lower.internal:8080',
    });
    expect(lower).toBeInstanceOf(HttpConnectProxyAgent);
    expect((lower as HttpConnectProxyAgent).proxyUrl.toString()).toBe('http://lower.internal:8080/');
  });

  it('uses HTTP_PROXY / http_proxy for ws:// URLs', () => {
    const agent = createWebSocketProxyAgent('ws://gateway.internal:8787/ws', {
      HTTP_PROXY: 'http://proxy.internal:3128',
    });
    expect(agent).toBeInstanceOf(HttpConnectProxyAgent);
    expect((agent as HttpConnectProxyAgent).secureEndpoint).toBe(false);

    // HTTPS_PROXY alone does not hijack plain ws:// targets
    expect(
      createWebSocketProxyAgent('ws://gateway.internal:8787/ws', {
        HTTPS_PROXY: 'http://proxy.internal:3128',
      }),
    ).toBeUndefined();
  });

  it('respects NO_PROXY / no_proxy exact, suffix, port, IPv6, and wildcard rules', () => {
    const envBase = { HTTPS_PROXY: 'http://proxy.internal:3128' };

    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        ...envBase,
        NO_PROXY: '*',
      }),
    ).toBeUndefined();

    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        ...envBase,
        NO_PROXY: 'lobehub.com',
      }),
    ).toBeUndefined();

    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        ...envBase,
        no_proxy: '.lobehub.com',
      }),
    ).toBeUndefined();

    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com:8443/ws', {
        ...envBase,
        NO_PROXY: 'device-gateway.lobehub.com:8443',
      }),
    ).toBeUndefined();

    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com:9443/ws', {
        ...envBase,
        NO_PROXY: 'device-gateway.lobehub.com:8443',
      }),
    ).toBeInstanceOf(HttpConnectProxyAgent);

    expect(
      createWebSocketProxyAgent('wss://[::1]:8443/ws', {
        ...envBase,
        NO_PROXY: '::1',
      }),
    ).toBeUndefined();
  });

  it('ignores malformed or non-HTTP proxy URLs safely', () => {
    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        HTTPS_PROXY: 'not-a-valid-url',
      }),
    ).toBeUndefined();
    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        HTTPS_PROXY: 'socks5://127.0.0.1:1080',
      }),
    ).toBeUndefined();
  });

  it('tunnels a real WebSocket connection through an HTTP CONNECT proxy with Proxy-Authorization', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const targetAddr = wss.address();
    const targetPort = typeof targetAddr === 'object' && targetAddr ? targetAddr.port : 0;

    wss.on('connection', (socket) => {
      socket.on('message', (data) => socket.send(`echo:${data.toString()}`));
    });

    const connectRequests: Array<{ auth?: string; url?: string }> = [];
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405).end();
    });
    proxyServer.on('connect', (req, clientSocket, head) => {
      connectRequests.push({
        auth: req.headers['proxy-authorization'],
        url: req.url,
      });
      const [host, portStr] = (req.url ?? '').split(':');
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address();
    const proxyPort = typeof proxyAddr === 'object' && proxyAddr ? proxyAddr.port : 0;

    try {
      const targetUrl = `ws://127.0.0.1:${targetPort}/ws`;
      const agent = createWebSocketProxyAgent(targetUrl, {
        HTTP_PROXY: `http://proxy-user:proxy-pass@127.0.0.1:${proxyPort}`,
      });
      expect(agent).toBeInstanceOf(HttpConnectProxyAgent);

      const reply = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(targetUrl, { agent });
        ws.once('open', () => ws.send('ping-via-proxy'));
        ws.once('message', (data) => {
          ws.close();
          resolve(data.toString());
        });
        ws.once('error', reject);
      });

      expect(reply).toBe('echo:ping-via-proxy');
      expect(connectRequests).toEqual([
        {
          auth: `Basic ${Buffer.from('proxy-user:proxy-pass').toString('base64')}`,
          url: `127.0.0.1:${targetPort}`,
        },
      ]);
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it('tunnels a real wss:// TLS WebSocket connection through an HTTP CONNECT proxy', async () => {
    const { cert, key } = generateSelfSignedCert();
    const httpsServer = https.createServer({ cert, key });
    const wss = new WebSocketServer({ server: httpsServer });
    await new Promise<void>((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));
    const targetAddr = httpsServer.address();
    const targetPort = typeof targetAddr === 'object' && targetAddr ? targetAddr.port : 0;

    wss.on('connection', (socket) => {
      socket.on('message', (data) => socket.send(`tls-echo:${data.toString()}`));
    });

    const connectTargets: string[] = [];
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405).end();
    });
    proxyServer.on('connect', (req, clientSocket, head) => {
      connectTargets.push(req.url ?? '');
      const [host, portStr] = (req.url ?? '').split(':');
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
      upstream.on('close', () => clientSocket.destroy());
      clientSocket.on('close', () => upstream.destroy());
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address();
    const proxyPort = typeof proxyAddr === 'object' && proxyAddr ? proxyAddr.port : 0;

    try {
      const targetUrl = `wss://127.0.0.1:${targetPort}/ws`;
      const agent = createWebSocketProxyAgent(targetUrl, {
        HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
      });
      expect(agent).toBeInstanceOf(HttpConnectProxyAgent);
      expect((agent as HttpConnectProxyAgent).protocol).toBe('https:');
      expect((agent as HttpConnectProxyAgent).defaultPort).toBe(443);

      const reply = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(targetUrl, { agent, rejectUnauthorized: false });
        ws.once('open', () => ws.send('hello-wss'));
        ws.once('message', (data) => {
          ws.once('close', () => resolve(data.toString()));
          ws.close();
        });
        ws.once('error', reject);
      });

      expect(reply).toBe('tls-echo:hello-wss');
      expect(connectTargets).toEqual([`127.0.0.1:${targetPort}`]);
    } finally {
      proxyServer.closeAllConnections();
      httpsServer.closeAllConnections();
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => wss.close(() => httpsServer.close(() => resolve())));
    }
  });

  it('fails cleanly when proxy credentials contain malformed percent-encoding (%ZZ)', async () => {
    const proxyServer = net.createServer((socket) => {
      socket.resume();
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address();
    const proxyPort = typeof proxyAddr === 'object' && proxyAddr ? proxyAddr.port : 0;

    try {
      const targetUrl = 'ws://127.0.0.1:9999/ws';
      const agent = createWebSocketProxyAgent(targetUrl, {
        HTTP_PROXY: `http://user%ZZ:pass@127.0.0.1:${proxyPort}`,
      });
      expect(agent).toBeInstanceOf(HttpConnectProxyAgent);

      const err = await new Promise<Error>((resolve) => {
        const ws = new WebSocket(targetUrl, { agent });
        ws.once('error', resolve);
      });

      expect(err).toBeInstanceOf(URIError);
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });

  it('honors handshake timeout and destroys the proxy socket when CONNECT stalls', async () => {
    let proxySideClosed = false;
    const proxyServer = net.createServer((socket) => {
      socket.resume();
      socket.once('close', () => {
        proxySideClosed = true;
      });
      // Intentionally never respond to CONNECT
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address();
    const proxyPort = typeof proxyAddr === 'object' && proxyAddr ? proxyAddr.port : 0;

    try {
      const targetUrl = 'ws://127.0.0.1:9999/ws';
      const agent = createWebSocketProxyAgent(targetUrl, {
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
      });

      const err = await new Promise<Error>((resolve) => {
        const ws = new WebSocket(targetUrl, { agent, handshakeTimeout: 100 });
        ws.once('error', resolve);
      });

      expect(err).toBeInstanceOf(Error);
      await new Promise((r) => setTimeout(r, 50));
      expect(proxySideClosed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });
});
