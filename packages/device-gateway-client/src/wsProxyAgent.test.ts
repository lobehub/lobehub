import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { HttpsProxyAgent } from 'https-proxy-agent';
import { generate as generateSelfSigned } from 'selfsigned';
import { describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { createWebSocketProxyAgent, resolveWebSocketProxyUrl } from './wsProxyAgent';

describe('resolveWebSocketProxyUrl / createWebSocketProxyAgent', () => {
  it('returns undefined when no proxy env vars are set', () => {
    expect(resolveWebSocketProxyUrl('wss://device-gateway.lobehub.com/ws', {})).toBeUndefined();
    expect(createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {})).toBeUndefined();
  });

  it('uses HTTPS_PROXY / https_proxy for wss:// URLs', () => {
    const upper = createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
      HTTPS_PROXY: 'http://proxy.internal:3128',
    });
    expect(upper).toBeInstanceOf(HttpsProxyAgent);
    expect((upper as HttpsProxyAgent<string>).proxy.toString()).toBe('http://proxy.internal:3128/');

    const lower = createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
      https_proxy: 'http://lower.internal:8080',
    });
    expect(lower).toBeInstanceOf(HttpsProxyAgent);
    expect((lower as HttpsProxyAgent<string>).proxy.toString()).toBe('http://lower.internal:8080/');
  });

  it('uses HTTP_PROXY / http_proxy for ws:// URLs', () => {
    const agent = createWebSocketProxyAgent('ws://gateway.internal:8787/ws', {
      HTTP_PROXY: 'http://proxy.internal:3128',
    });
    expect(agent).toBeInstanceOf(HttpsProxyAgent);
    expect((agent as HttpsProxyAgent<string>).proxy.toString()).toBe('http://proxy.internal:3128/');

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
        NO_PROXY: 'device-gateway.lobehub.com',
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
    ).toBeInstanceOf(HttpsProxyAgent);

    expect(
      createWebSocketProxyAgent('wss://[::1]:8443/ws', {
        ...envBase,
        NO_PROXY: '[::1]',
      }),
    ).toBeUndefined();
  });

  it('ignores malformed or non-HTTP proxy URLs safely', () => {
    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        HTTPS_PROXY: 'http://[::1',
      }),
    ).toBeUndefined();
    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        HTTPS_PROXY: 'socks5://127.0.0.1:1080',
      }),
    ).toBeUndefined();
    expect(
      createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
        HTTPS_PROXY: 'http://user%ZZ:pass@127.0.0.1:8080',
      }),
    ).toBeUndefined();
  });

  it('tunnels a real ws:// WebSocket connection through an HTTP CONNECT proxy with Proxy-Authorization', async () => {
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
      expect(agent).toBeInstanceOf(HttpsProxyAgent);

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
    const pems = await generateSelfSigned([{ name: 'commonName', value: '127.0.0.1' }], {
      algorithm: 'sha256',
      keyType: 'ec',
    });
    const httpsServer = https.createServer({ cert: pems.cert, key: pems.private });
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
      expect(agent).toBeInstanceOf(HttpsProxyAgent);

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

  it('falls back to ALL_PROXY when protocol-specific proxy is unset', () => {
    const agent = createWebSocketProxyAgent('wss://device-gateway.lobehub.com/ws', {
      ALL_PROXY: 'http://all-proxy.internal:3128',
    });
    expect(agent).toBeInstanceOf(HttpsProxyAgent);
    expect((agent as HttpsProxyAgent<string>).proxy.toString()).toBe(
      'http://all-proxy.internal:3128/',
    );
  });

  it('surfaces an error when the proxy rejects CONNECT with 407', async () => {
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405).end();
    });
    proxyServer.on('connect', (_req, clientSocket) => {
      clientSocket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n',
      );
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
        const ws = new WebSocket(targetUrl, { agent });
        ws.once('error', resolve);
      });

      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain('407');
    } finally {
      proxyServer.closeAllConnections();
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });
});
