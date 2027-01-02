import http from 'node:http';
import net, { type AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  closeAllLocalCredentialProxies,
  resetLocalProxyTelemetryState,
  startAntigravityOAuthLocalProxy,
  startClaudeOAuthLocalProxy,
  startCodexChatGPTLocalProxy,
} from './localCredentialProxy';
import { createEgressProxyFetch, parseLocalProxyEgress } from './localCredentialProxyEgress';

const FUTURE = '2099-01-01T00:00:00.000Z';

afterEach(async () => {
  await closeAllLocalCredentialProxies();
  resetLocalProxyTelemetryState();
});

const startTargetServer = async () => {
  const seen: Array<{ authorization: string | undefined; path: string | undefined }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ authorization: req.headers.authorization, path: req.url });
    res.writeHead(200, {
      'anthropic-ratelimit-unified-5h-utilization': '0.25',
      'anthropic-ratelimit-unified-status': 'allowed',
      'content-type': 'application/json',
    });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
    seen,
  };
};

/** Minimal RFC 1928 + RFC 1929 SOCKS5 server supporting username/password auth and IPv4/domain CONNECT. */
const startSocks5Server = async (expectedUser: string, expectedPass: string) => {
  const connections: Array<{ authOk: boolean; host: string; port: number }> = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => {});

    let stage: 'auth' | 'connect' | 'greeting' | 'tunnel' = 'greeting';
    let buffer = Buffer.alloc(0);

    client.on('data', (chunk) => {
      if (stage === 'tunnel') return;
      buffer = Buffer.concat([buffer, chunk]);

      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const nMethods = buffer[1]!;
        if (buffer.length < 2 + nMethods) return;
        buffer = buffer.subarray(2 + nMethods);
        stage = 'auth';
        // Select username/password auth (0x02).
        client.write(Buffer.from([0x05, 0x02]));
      }

      if (stage === 'auth') {
        if (buffer.length < 2) return;
        const uLen = buffer[1]!;
        if (buffer.length < 2 + uLen + 1) return;
        const user = buffer.subarray(2, 2 + uLen).toString('utf8');
        const pLen = buffer[2 + uLen]!;
        if (buffer.length < 3 + uLen + pLen) return;
        const pass = buffer.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
        buffer = buffer.subarray(3 + uLen + pLen);
        const authOk = user === expectedUser && pass === expectedPass;
        client.write(Buffer.from([0x01, authOk ? 0x00 : 0x01]));
        if (!authOk) {
          client.end();
          return;
        }
        stage = 'connect';
      }

      if (stage === 'connect') {
        if (buffer.length < 4) return;
        const atyp = buffer[3]!;
        let host: string;
        let offset: number;
        if (atyp === 0x01) {
          if (buffer.length < 10) return;
          host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          if (buffer.length < 5) return;
          const hLen = buffer[4]!;
          if (buffer.length < 5 + hLen + 2) return;
          host = buffer.subarray(5, 5 + hLen).toString('utf8');
          offset = 5 + hLen;
        } else {
          client.end();
          return;
        }
        const port = buffer.readUInt16BE(offset);
        const remainder = buffer.subarray(offset + 2);
        buffer = Buffer.alloc(0);
        stage = 'tunnel';
        connections.push({ authOk: true, host, port });

        const upstream = net.connect(port, host, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (remainder.length > 0) upstream.write(remainder);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        sockets.add(upstream);
        upstream.on('close', () => sockets.delete(upstream));
        upstream.on('error', () => client.destroy());
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
    connections,
    port,
  };
};

describe('parseLocalProxyEgress & SSRF guards', () => {
  it('validates supported protocols and rejects malformed egress configs without leaking secrets', () => {
    expect(
      parseLocalProxyEgress(
        {
          host: '203.0.113.42',
          password: 'super-secret-password',
          port: 1080,
          protocol: 'socks5',
          username: 'isp-user',
        },
        'Claude Code',
      ),
    ).toEqual({
      host: '203.0.113.42',
      password: 'super-secret-password',
      port: 1080,
      protocol: 'socks5',
      username: 'isp-user',
    });

    for (const bad of [
      { host: '203.0.113.42', port: 1080, protocol: 'ftp' },
      { host: '203.0.113.42', port: 0, protocol: 'socks5' },
      { host: '203.0.113.42', port: 70_000, protocol: 'socks5' },
      { host: 'user:pass@203.0.113.42', port: 1080, protocol: 'socks5' },
      { host: '', port: 1080, protocol: 'http' },
    ]) {
      expect(() => parseLocalProxyEgress(bad, 'Claude Code')).toThrow(/invalid egress proxy/);
    }
  });

  it('refuses private and loopback proxy hosts unless explicitly opted in for tests', async () => {
    await expect(
      createEgressProxyFetch({ host: '127.0.0.1', port: 1080, protocol: 'socks5' }),
    ).rejects.toThrow(/private or loopback/);
    await expect(
      createEgressProxyFetch({ host: '169.254.169.254', port: 80, protocol: 'http' }),
    ).rejects.toThrow(/private or loopback/);
    await expect(
      createEgressProxyFetch(
        { host: 'proxy.internal.test', port: 1080, protocol: 'socks5' },
        { lookupHost: async () => ['10.0.0.5'] },
      ),
    ).rejects.toThrow(/unavailable or private/);
  });
});

describe('localCredentialProxy egress proxy tunneling', () => {
  it('tunnels upstream Claude requests through an authenticated SOCKS5 proxy while keeping rate-limit reports direct', async () => {
    const target = await startTargetServer();
    const socks = await startSocks5Server('isp-u', 'isp-p');
    const directFetch = vi.fn(async () => new Response('{"result":"recorded"}', { status: 200 }));

    try {
      const handle = await startClaudeOAuthLocalProxy(
        {
          accountKey: 'pur-socks-1',
          egressProxy: {
            host: '127.0.0.1',
            password: 'isp-p',
            port: socks.port,
            protocol: 'socks5',
            username: 'isp-u',
          },
          expiresAt: FUTURE,
          reportRateLimit: true,
          token: 'real-claude-oauth-token',
          type: 'claude-oauth-local-proxy',
          upstreamBaseUrl: target.baseUrl,
        },
        {
          allowLoopbackEgressProxyForTest: true,
          fetch: directFetch as unknown as typeof fetch,
          reportAuthToken: 'op-jwt-1',
          reportServerUrl: 'https://cloud.lobehub.test',
        },
      );

      const res = await fetch(`${handle.baseUrl}/v1/messages`, {
        body: JSON.stringify({ max_tokens: 1, messages: [], model: 'claude-sonnet-4-5' }),
        headers: {
          'Authorization': `Bearer ${handle.runToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(socks.connections).toHaveLength(1);
      expect(socks.connections[0]).toMatchObject({ authOk: true, host: '127.0.0.1' });
      expect(target.seen).toHaveLength(1);
      expect(target.seen[0]).toEqual({
        authorization: 'Bearer real-claude-oauth-token',
        path: '/v1/messages',
      });

      // Rate-limit reporting to Cloud must stay on the direct fetch, never through the upstream SOCKS5 proxy.
      await vi.waitFor(() => {
        expect(directFetch).toHaveBeenCalledTimes(1);
      });
      expect(String(directFetch.mock.calls[0]?.[0])).toBe(
        'https://cloud.lobehub.test/api/agent/cc-bundle-relay/usage',
      );

      await handle.close();
    } finally {
      await socks.close();
      await target.close();
    }
  });

  it('passes egressProxy through to Codex and Antigravity local proxies and closes the dispatcher on shutdown', async () => {
    const closeSpy = vi.fn(async () => {});
    const proxiedFetch = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const createEgressFetch = vi.fn(async () => ({
      close: closeSpy,
      fetch: proxiedFetch as unknown as typeof fetch,
    }));

    const codex = await startCodexChatGPTLocalProxy(
      {
        accountId: 'chatgpt-acc-1',
        egressProxy: { host: '203.0.113.10', port: 1080, protocol: 'socks5' },
        expiresAt: FUTURE,
        token: 'real-codex-token',
        type: 'codex-chatgpt-local-proxy',
      },
      { createEgressFetch },
    );

    const agy = await startAntigravityOAuthLocalProxy(
      {
        egressProxy: { host: '203.0.113.11', port: 8080, protocol: 'http' },
        expiresAt: FUTURE,
        token: 'real-agy-token',
        type: 'antigravity-oauth-local-proxy',
      },
      { createEgressFetch },
    );

    const codexRes = await fetch(`${codex.baseUrl}/responses`, {
      body: '{}',
      headers: { 'Authorization': `Bearer ${codex.runToken}`, 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(codexRes.status).toBe(200);

    const agyRes = await fetch(`${agy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { 'Authorization': `Bearer ${agy.runToken}`, 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(agyRes.status).toBe(200);

    expect(createEgressFetch).toHaveBeenCalledTimes(2);
    expect(proxiedFetch).toHaveBeenCalledTimes(2);

    await codex.close();
    await agy.close();
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });
});
