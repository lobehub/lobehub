import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayHttpClient } from './http';

const createAgentRunInput = (): Parameters<GatewayHttpClient['dispatchAgentRun']>[0] => ({
  agentType: 'claude-code',
  assistantMessageId: 'asst-1',
  jwt: 'jwt',
  operationId: 'op-1',
  prompt: 'run',
  topicId: 'tpc-1',
  userId: 'user-1',
});

const createSuccessfulToolResponse = () => ({
  json: vi.fn().mockResolvedValue({ content: 'ok', success: true }),
  ok: true,
});

describe('GatewayHttpClient', () => {
  let client: GatewayHttpClient;

  beforeEach(() => {
    client = new GatewayHttpClient({
      gatewayUrl: 'https://gateway.test.com',
      serviceToken: 'test-service-token',
    });
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockFetch(response: Partial<Response>) {
    const res = {
      json: vi.fn().mockResolvedValue(response.json ? response.json() : {}),
      ok: response.ok ?? true,
      status: response.status ?? 200,
      text: vi.fn().mockResolvedValue(''),
      ...response,
    };
    // Re-bind json/text if the response object had them
    if ('json' in response && typeof response.json === 'function') {
      res.json = response.json;
    }
    if ('text' in response && typeof response.text === 'function') {
      res.text = response.text;
    }
    vi.mocked(fetch).mockResolvedValue(res as any);
    return res;
  }

  it.each(['Authorization', 'authorization'])(
    'sends extra headers on every call but never %s',
    async (name) => {
      client = new GatewayHttpClient({
        gatewayUrl: 'https://gateway.test.com',
        headers: { [name]: 'Bearer other', 'x-proxy-pass': 'pass' },
        serviceToken: 'test-service-token',
      });
      mockFetch({ json: vi.fn().mockResolvedValue({}), ok: true });

      await client.queryDeviceStatus('user-1');
      await client['request']('/api/device/tunnels', 'GET');

      expect(fetch).toHaveBeenCalledTimes(2);
      for (const [, init] of vi.mocked(fetch).mock.calls) {
        const headers = new Headers(init?.headers);
        expect(headers.get('x-proxy-pass')).toBe('pass');
        expect(headers.get('authorization')).toBe('Bearer test-service-token');
      }
    },
  );

  it('sends only the calls with a deadline through the given fetch', async () => {
    const patient = vi.fn().mockResolvedValue(createSuccessfulToolResponse());
    client = new GatewayHttpClient({
      fetch: patient,
      gatewayUrl: 'https://gateway.test.com',
      serviceToken: 'test-service-token',
    });
    mockFetch({ json: vi.fn().mockResolvedValue({ success: true }), ok: true });

    await client.executeToolCall(
      { timeout: 600_000, userId: 'user-1' },
      { apiName: 'runCommand', arguments: '{}', identifier: 'lobe-local-system' },
    );
    expect(patient).toHaveBeenCalledOnce();
    expect(patient.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(fetch).not.toHaveBeenCalled();

    await client.dispatchAgentRun(createAgentRunInput());
    expect(patient).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  describe('queryDeviceStatus', () => {
    it('should return device status on success', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ deviceCount: 2, online: true }),
        ok: true,
      });

      const result = await client.queryDeviceStatus('user-1');

      expect(result).toEqual({ deviceCount: 2, online: true });
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/status',
        expect.objectContaining({
          body: JSON.stringify({ userId: 'user-1' }),
          headers: {
            'Authorization': 'Bearer test-service-token',
            'Content-Type': 'application/json',
          },
          method: 'POST',
        }),
      );
    });

    it('surfaces a non-ok response instead of reporting nothing online', async () => {
      // Previously returned `{ deviceCount: 0, online: false }`, which is
      // indistinguishable from a genuinely empty pool — the caller could not
      // tell "no devices" from "the gateway never answered".
      mockFetch({ ok: false, status: 500 });

      await expect(client.queryDeviceStatus('user-1')).rejects.toThrow('responded 500');
    });

    it('should handle missing fields in response', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({}),
        ok: true,
      });

      const result = await client.queryDeviceStatus('user-1');

      expect(result).toEqual({ deviceCount: 0, online: false });
    });
  });

  describe('queryDeviceList', () => {
    it('should return device list on success', async () => {
      const devices = [
        { connectedAt: 1000, deviceId: 'd1', hostname: 'host1', platform: 'darwin' },
      ];
      mockFetch({
        json: vi.fn().mockResolvedValue({ devices }),
        ok: true,
      });

      const result = await client.queryDeviceList('user-1');

      expect(result).toEqual(devices);
    });

    it('surfaces a non-ok response instead of reporting an empty pool', async () => {
      // The empty array used to be returned for a 5xx too, so a gateway blip
      // became an authoritative "every device is offline" for the run that
      // asked — which is what silently rerouted device-bound work elsewhere.
      mockFetch({ ok: false, status: 503 });

      await expect(client.queryDeviceList('user-1')).rejects.toThrow('responded 503');
    });

    it('bounds the read with a timeout', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ devices: [] }), ok: true });

      await client.queryDeviceList('user-1');

      // `post` applies no deadline unless asked, so an unanswered read would
      // otherwise hang for as long as the socket stays open.
      expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ signal: expect.anything() });
    });

    it('should return empty array when devices is not an array', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ devices: 'not-array' }),
        ok: true,
      });

      const result = await client.queryDeviceList('user-1');

      expect(result).toEqual([]);
    });

    it('should return empty array when devices is missing', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({}),
        ok: true,
      });

      const result = await client.queryDeviceList('user-1');

      expect(result).toEqual([]);
    });
  });

  describe('executeToolCall', () => {
    it('should return tool call result on success', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: 'file contents', success: true }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result).toEqual({
        content: 'file contents',
        error: undefined,
        state: undefined,
        success: true,
      });
    });

    it("keeps the device's own execution time", async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: 'ok', executionTimeMs: 42, success: true }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.deviceExecutionTime).toBe(42);
    });

    it('surfaces the failure text when the device fails with empty content', async () => {
      // `typeof '' === 'string'` used to short-circuit the error fallback, so a
      // device api with no handler reached the model as an empty, successful-
      // looking result — observed live as a builder calling `screenshot`
      // fifteen times against a device with no browser handler.
      mockFetch({
        json: vi
          .fn()
          .mockResolvedValue({ content: '', error: 'Unknown tool API: navigate', success: false }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'navigate', arguments: '{}', identifier: 'lobe-browser' },
      );

      expect(result).toEqual({
        content: 'Unknown tool API: navigate',
        error: 'Unknown tool API: navigate',
        state: undefined,
        success: false,
      });
    });

    /** @example The HTTP client preserves target context on a missing workspace device. */
    it('returns structured retryable data for DEVICE_NOT_FOUND', async () => {
      mockFetch({
        ok: false,
        status: 404,
        text: vi.fn().mockResolvedValue('DEVICE_NOT_FOUND'),
      });

      const result = await client.executeToolCall(
        {
          deviceId: 'workspace-device-1',
          userId: 'user-1',
          workspaceId: 'workspace-1',
        },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.errorData).toEqual({
        code: 'DEVICE_NOT_FOUND',
        deviceId: 'workspace-device-1',
        retryable: true,
        scope: 'workspace',
        workspaceId: 'workspace-1',
      });
    });

    it('keeps a deliberate empty success result empty', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: '', success: true }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'noop', arguments: '{}', identifier: 'test' },
      );

      expect(result.content).toBe('');
      expect(result.success).toBe(true);
    });

    it('should preserve structured state alongside content', async () => {
      // The wire envelope carries `state` separately from `content`. This is
      // what makes `pluginState` work end-to-end for remote device tool calls.
      mockFetch({
        json: vi.fn().mockResolvedValue({
          content: 'Renamed shell-1 → /tmp/foo',
          state: { commandId: 'shell-1', exitCode: 0, stdout: 'ok' },
          success: true,
        }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'runCommand', arguments: '{}', identifier: 'test' },
      );

      expect(result.content).toBe('Renamed shell-1 → /tmp/foo');
      expect(result.state).toEqual({ commandId: 'shell-1', exitCode: 0, stdout: 'ok' });
      expect(result.success).toBe(true);
    });

    it('should handle non-string content', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: { key: 'value' }, success: true }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.content).toBe(JSON.stringify({ key: 'value' }));
    });

    it('should return empty content when content and error are missing', async () => {
      // Regression guard: previously the client JSON.stringify'd the entire
      // response body when `content` was missing, leaking `success`/`state`
      // into the LLM-facing content string. The fix returns empty content
      // instead — the structured payload, if any, is read from `state`.
      mockFetch({
        json: vi.fn().mockResolvedValue({ success: true, state: { foo: 'bar' } }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.content).toBe('');
      expect(result.state).toEqual({ foo: 'bar' });
    });

    it('should handle missing success field', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: 'ok' }),
        ok: true,
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(true);
    });

    it('should handle non-ok response', async () => {
      mockFetch({
        ok: false,
        status: 500,
        text: vi.fn().mockResolvedValue('Internal Server Error'),
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('Internal Server Error');
      expect(result.content).toContain('HTTP 500');
    });

    it('should handle non-ok response with text() failure', async () => {
      mockFetch({
        ok: false,
        status: 500,
        text: vi.fn().mockRejectedValue(new Error('read error')),
      });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      // With no gateway body to quote, the code carries the diagnosis instead
      // of a bare status.
      expect(result.error).toBe('DEVICE_GATEWAY_ERROR (HTTP 500)');
    });

    it('explains a 503 as an undelivered call that is safe to retry', async () => {
      // A bare `Device tool call failed (HTTP 503)` told the model nothing about
      // whether the tool ran, so it either abandoned a device that was one retry
      // from answering or re-ran a mutating command blindly.
      mockFetch({ ok: false, status: 503, text: vi.fn().mockResolvedValue('DEVICE_OFFLINE') });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'runCommand', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain('never ran on it');
      expect(result.content).toContain('retrying the same call is safe');
      expect(result.content).toContain('HTTP 503');
      // The gateway's own code stays verbatim for downstream matching.
      expect(result.error).toBe('DEVICE_OFFLINE');
      expect(result.content).toContain('DEVICE_OFFLINE');
    });

    it('warns that a 504 may still be running on the device', async () => {
      // The opposite of 503: the call WAS delivered, so repeating a write can
      // double-apply it.
      mockFetch({ ok: false, status: 504, text: vi.fn().mockResolvedValue('') });

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'writeFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain('did not answer before the deadline');
      expect(result.content).toContain('do NOT blindly repeat');
      expect(result.error).toBe('DEVICE_RESPONSE_TIMEOUT (HTTP 504)');
    });

    it('describes a client-side timeout instead of leaking the abort error', async () => {
      // `AbortSignal.timeout` rejects the fetch, which used to escape as a bare
      // `The operation was aborted due to timeout` — indistinguishable from the
      // tool itself failing.
      const timeout = Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      });
      vi.mocked(fetch).mockRejectedValue(timeout);

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'runCommand', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain('timed out before the device answered');
      expect(result.error).toContain('DEVICE_RESPONSE_TIMEOUT');
    });

    it('describes an unreachable gateway host', async () => {
      vi.mocked(fetch).mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.1:443' },
        }),
      );

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.content).toContain('Could not reach the device gateway');
      expect(result.error).toContain('DEVICE_GATEWAY_UNREACHABLE');
    });

    it('does not tell the model a call never ran when the connection dropped after sending', async () => {
      vi.mocked(fetch).mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'UND_ERR_SOCKET', message: 'other side closed' },
        }),
      );

      const result = await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'writeFile', arguments: '{}', identifier: 'test' },
      );

      expect(result.success).toBe(false);
      expect(result.content).not.toContain('never ran');
      expect(result.content).toContain('unclear whether the device ran it');
      expect(result.error).toContain('DEVICE_GATEWAY_ERROR');
    });

    it('should pass optional deviceId and timeout', async () => {
      mockFetch(createSuccessfulToolResponse());
      const signal = AbortSignal.abort();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);

      await client.executeToolCall(
        { deviceId: 'device-1', timeout: 5000, userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(timeoutSpy).toHaveBeenCalledWith(65_000);
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/tool-call',
        expect.objectContaining({
          body: expect.stringContaining('"deviceId":"device-1"'),
          signal,
        }),
      );
      // Builtin calls are tagged so the device routes on `type`, not payload shape.
      const init = vi.mocked(fetch).mock.calls[0][1];
      const body = JSON.parse((init as RequestInit).body as string);
      expect(body.toolCall.type).toBe('tool');
    });

    it("waits out the gateway's reconnect window so an offline device reads as offline", async () => {
      // The gateway holds an undelivered call for `timeout + 45s` before it
      // answers 503 DEVICE_OFFLINE. Aborting earlier turned every offline
      // device into "timed out, the work may still be running".
      const GATEWAY_RECOVERY_WINDOW_MS = 45_000;
      mockFetch(createSuccessfulToolResponse());
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());

      await client.executeToolCall(
        { deviceId: 'device-1', timeout: 10_000, userId: 'user-1' },
        { apiName: 'runCommand', arguments: '{}', identifier: 'test' },
      );

      expect(timeoutSpy.mock.calls[0][0]).toBeGreaterThan(10_000 + GATEWAY_RECOVERY_WINDOW_MS);
    });

    it('never pads a call past the agent function window', async () => {
      mockFetch(createSuccessfulToolResponse());
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());

      await client.executeToolCall(
        { deviceId: 'device-1', timeout: 760_000, userId: 'user-1' },
        { apiName: 'runCommand', arguments: '{}', identifier: 'test' },
      );

      expect(timeoutSpy).toHaveBeenCalledWith(800_000);
    });

    it('should pass optional operationId', async () => {
      mockFetch(createSuccessfulToolResponse());

      await client.executeToolCall(
        { operationId: 'op-1', userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      const init = vi.mocked(fetch).mock.calls[0][1];
      const body = JSON.parse((init as RequestInit).body as string);
      expect(body.operationId).toBe('op-1');
    });

    it('should use default gateway timeout plus HTTP caller padding when timeout is absent', async () => {
      mockFetch(createSuccessfulToolResponse());
      const signal = AbortSignal.abort();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);

      await client.executeToolCall(
        { userId: 'user-1' },
        { apiName: 'readFile', arguments: '{}', identifier: 'test' },
      );

      expect(timeoutSpy).toHaveBeenCalledWith(90_000);
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/tool-call',
        expect.objectContaining({ signal }),
      );
    });
  });

  describe('dispatchAgentRun', () => {
    it('should return success for accepted agent runs', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ success: true }),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ success: true });
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/agent/run',
        expect.objectContaining({
          body: expect.stringContaining('"assistantMessageId":"asst-1"'),
        }),
      );
    });

    it('should preserve backward compatibility when accepted response has no JSON body', async () => {
      mockFetch({
        json: vi.fn().mockRejectedValue(new Error('empty body')),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ success: true });
    });

    it('should surface rejected agent-run acks returned with HTTP 200', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({
          reason: 'spawn failed',
          status: 'rejected',
        }),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ error: 'DEVICE_REJECTED: spawn failed', success: false });
    });

    it('should surface success false returned with HTTP 200', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ error: 'DEVICE_OFFLINE', success: false }),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ error: 'DEVICE_OFFLINE', success: false });
    });

    it('should surface non-ok agent-run responses', async () => {
      mockFetch({
        ok: false,
        status: 503,
        text: vi.fn().mockResolvedValue('DEVICE_OFFLINE'),
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ error: 'DEVICE_OFFLINE', success: false });
    });

    it('returns the connection the gateway sent an accepted run to', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({
          client: {
            channel: 'desktop',
            connectionId: 'conn-lobehub',
            userAgent: 'LobeHub Desktop/2.3.8-canary.1',
          },
          success: true,
        }),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({
        connection: {
          channel: 'desktop',
          connectionId: 'conn-lobehub',
          userAgent: 'LobeHub Desktop/2.3.8-canary.1',
        },
        success: true,
      });
    });

    it('keeps the target connection of a run that was sent but never acknowledged', async () => {
      mockFetch({
        ok: false,
        status: 504,
        text: vi.fn().mockResolvedValue(
          JSON.stringify({
            client: { channel: 'desktop', connectionId: 'conn-lobot', userAgent: 'Lobot/0.1.1' },
            error: 'TIMEOUT',
            success: false,
          }),
        ),
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result.success).toBe(false);
      expect(result.connection).toEqual({
        channel: 'desktop',
        connectionId: 'conn-lobot',
        userAgent: 'Lobot/0.1.1',
      });
    });

    it('drops a malformed connection report', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({
          client: { channel: 'desktop', userAgent: 42 },
          success: true,
        }),
        ok: true,
      });

      const result = await client.dispatchAgentRun(createAgentRunInput());

      expect(result).toEqual({ success: true });
    });

    it('sends the run credential in the body and never echoes it in a failure', async () => {
      const token = 'sk-ant-oat01-run-credential';
      const runCredential = {
        provider: 'claude-code' as const,
        secret: {
          expiresAt: '2026-12-01T00:00:00.000Z',
          token,
          type: 'claude-oauth-token' as const,
        },
      };
      mockFetch({
        ok: false,
        status: 400,
        text: vi.fn().mockResolvedValue(`bad request: {"token":"${token}"}`),
      });

      const result = await client.dispatchAgentRun({ ...createAgentRunInput(), runCredential });

      const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
      expect(body.runCredential).toEqual(runCredential);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).not.toContain(token);
      expect(result.error).toContain('[redacted]');
    });

    /** @example A pre-acceptance 404 keeps enough context for an outer agent to retry. */
    it('returns structured retry context for a missing agent-run target', async () => {
      mockFetch({
        ok: false,
        status: 404,
        text: vi.fn().mockResolvedValue('DEVICE_NOT_FOUND'),
      });

      const result = await client.dispatchAgentRun({
        agentType: 'claude-code',
        assistantMessageId: 'asst-1',
        deviceId: 'device-1',
        jwt: 'jwt',
        operationId: 'op-1',
        prompt: 'run',
        topicId: 'tpc-1',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      });

      expect(result.errorData).toEqual({
        code: 'DEVICE_NOT_FOUND',
        deviceId: 'device-1',
        retryable: true,
        scope: 'workspace',
        workspaceId: 'workspace-1',
      });
    });
  });

  describe('executeMcpCall', () => {
    it('should tunnel the call over the tool-call relay with stdio params', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({
          content: 'stock data',
          state: { rows: 3 },
          success: true,
        }),
        ok: true,
      });

      const result = await client.executeMcpCall({
        apiName: 'getStock',
        arguments: '{"symbol":"AAPL"}',
        deviceId: 'device-1',
        identifier: 'kimi-datasource',
        params: {
          args: ['stock-mcp'],
          command: 'npx',
          env: { TOKEN: 'secret' },
          name: 'kimi-datasource',
          type: 'stdio',
        },
        userId: 'user-1',
      });

      expect(result).toEqual({
        content: 'stock data',
        error: undefined,
        state: { rows: 3 },
        success: true,
      });

      // Rides the same endpoint as executeToolCall; the device routes on the
      // explicit `toolCall.type` discriminator, not on the shape of the payload.
      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe('https://gateway.test.com/api/device/tool-call');
      const body = JSON.parse((init as RequestInit).body as string);
      expect(body.toolCall.type).toBe('mcp');
      expect(body.toolCall.identifier).toBe('kimi-datasource');
      expect(body.toolCall.params.command).toBe('npx');
      expect(body.toolCall.params.env).toEqual({ TOKEN: 'secret' });
      // Routing fields are lifted out of the call descriptor, not tunneled.
      expect(body.toolCall.deviceId).toBeUndefined();
      expect(body.deviceId).toBe('device-1');
    });

    it('sends the client the caller picked for the device', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: 'ok', success: true }),
        ok: true,
      });

      await client.executeMcpCall({
        apiName: 'echo',
        arguments: '{}',
        clientKinds: ['cli'],
        deviceId: 'device-1',
        identifier: 'echo-mcp',
        params: { args: [], command: 'echo-mcp', name: 'echo-mcp', type: 'stdio' },
        userId: 'user-1',
      });

      const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
      expect(body.clientKinds).toEqual(['cli']);
      expect(body.toolCall.clientKinds).toBeUndefined();
    });

    it('should surface non-ok responses as a failed result', async () => {
      mockFetch({
        ok: false,
        status: 503,
        text: vi.fn().mockResolvedValue('DEVICE_OFFLINE'),
      });

      const result = await client.executeMcpCall({
        apiName: 'getStock',
        arguments: '{}',
        identifier: 'kimi-datasource',
        params: { args: [], command: 'npx', name: 'kimi-datasource', type: 'stdio' },
        userId: 'user-1',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('DEVICE_OFFLINE');
    });
  });

  describe('executeMessageApi', () => {
    it('should return message API result on success', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: '{"guid":"sent-1"}', success: true }),
        ok: true,
      });

      const result = await client.executeMessageApi(
        { userId: 'user-1' },
        { apiName: 'sendText', payload: { chatGuid: 'chat-1' }, platform: 'imessage' },
      );

      expect(result).toEqual({ content: '{"guid":"sent-1"}', error: undefined, success: true });
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/message-api',
        expect.objectContaining({
          body: JSON.stringify({
            api: { apiName: 'sendText', payload: { chatGuid: 'chat-1' }, platform: 'imessage' },
            userId: 'user-1',
          }),
        }),
      );
    });

    it('should handle non-string content', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ content: { ok: true }, success: true }),
        ok: true,
      });

      const result = await client.executeMessageApi(
        { userId: 'user-1' },
        { apiName: 'ping', payload: {}, platform: 'imessage' },
      );

      expect(result.content).toBe(JSON.stringify({ ok: true }));
    });

    it('should handle non-ok response', async () => {
      mockFetch({
        ok: false,
        status: 503,
        text: vi.fn().mockResolvedValue('Desktop offline'),
      });

      const result = await client.executeMessageApi(
        { userId: 'user-1' },
        { apiName: 'ping', payload: {}, platform: 'imessage' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('Desktop offline');
      expect(result.content).toContain('The device is not reachable right now');
      expect(result.content).toContain('message API call');
      expect(result.content).toContain('HTTP 503');
    });

    it('should pass optional deviceId and timeout', async () => {
      mockFetch(createSuccessfulToolResponse());

      await client.executeMessageApi(
        { deviceId: 'device-1', timeout: 5000, userId: 'user-1' },
        { apiName: 'ping', payload: {}, platform: 'imessage' },
      );

      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/device/message-api',
        expect.objectContaining({
          body: expect.stringContaining('"deviceId":"device-1"'),
        }),
      );
    });
  });

  describe('getDeviceSystemInfo', () => {
    it('should return system info on success', async () => {
      const systemInfo = {
        arch: 'x64',
        desktopPath: '/home/test/Desktop',
        documentsPath: '/home/test/Documents',
        downloadsPath: '/home/test/Downloads',
        homePath: '/home/test',
        musicPath: '/home/test/Music',
        picturesPath: '/home/test/Pictures',
        userDataPath: '/home/test/.lobehub',
        videosPath: '/home/test/Videos',
        workingDirectory: '/home/test',
      };
      mockFetch({
        json: vi.fn().mockResolvedValue({ success: true, systemInfo }),
        ok: true,
      });

      const result = await client.getDeviceSystemInfo('user-1', 'device-1');

      expect(result).toEqual({ success: true, systemInfo });
    });

    it('should return failure on non-ok response', async () => {
      mockFetch({ ok: false });

      const result = await client.getDeviceSystemInfo('user-1', 'device-1');

      expect(result).toEqual({ success: false });
    });

    it('keeps the gateway reason on a non-ok response', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({ error: 'TIMEOUT', success: false }),
        ok: false,
      });

      const result = await client.getDeviceSystemInfo('user-1', 'device-1');

      expect(result).toEqual({ error: 'TIMEOUT', success: false });
    });

    it('bounds the read with a timeout', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ success: true, systemInfo: {} }), ok: true });

      await client.getDeviceSystemInfo('user-1', 'device-1');

      // Without a deadline an unanswered device would park the agent run for
      // as long as the socket stays open instead of degrading to no system info.
      expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ signal: expect.anything() });
    });

    it('should handle missing success field', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({}),
        ok: true,
      });

      const result = await client.getDeviceSystemInfo('user-1', 'device-1');

      expect(result.success).toBe(false);
    });
  });

  describe('invokeRpc', () => {
    it('forwards method + params and returns data on success', async () => {
      const data = { instructions: [], skills: [] };
      mockFetch({
        json: vi.fn().mockResolvedValue({ data, success: true }),
        ok: true,
      });

      const result = await client.invokeRpc(
        { deviceId: 'device-1', userId: 'user-1' },
        { method: 'initWorkspace', params: { scope: '/proj' } },
      );

      expect(result).toEqual({ data, error: undefined, success: true });
      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe('https://gateway.test.com/api/device/rpc');
      expect(JSON.parse((init as any).body)).toEqual({
        deviceId: 'device-1',
        method: 'initWorkspace',
        params: { scope: '/proj' },
        userId: 'user-1',
      });
    });

    it('forwards the preferred channel when one is given', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ data: {}, success: true }), ok: true });

      await client.invokeRpc(
        { channel: 'desktop', deviceId: 'device-1', userId: 'user-1' },
        { method: 'getAppUpdateState' },
      );

      const [, init] = vi.mocked(fetch).mock.calls[0];
      expect(JSON.parse((init as any).body)).toMatchObject({
        channel: 'desktop',
        method: 'getAppUpdateState',
      });
    });

    it('reports the connection that answered and addresses it in a later call', async () => {
      const answered = { channel: 'desktop', connectionId: 'app-1' };
      mockFetch({
        json: vi.fn().mockResolvedValue({ client: answered, data: {}, success: true }),
        ok: true,
      });

      const created = await client.invokeRpc(
        { deviceId: 'device-1', userId: 'user-1' },
        { method: 'createDeviceSecretRequest' },
      );
      expect(created.client).toEqual(answered);

      await client.invokeRpc(
        {
          connectionId: created.client?.connectionId,
          deviceId: 'device-1',
          userId: 'user-1',
        },
        { method: 'deliverDeviceSecret' },
      );
      const [, init] = vi.mocked(fetch).mock.calls[1];
      expect(JSON.parse((init as any).body)).toMatchObject({
        connectionId: 'app-1',
        method: 'deliverDeviceSecret',
      });
    });

    it('returns failure on non-ok response', async () => {
      mockFetch({ ok: false, status: 503, text: vi.fn().mockResolvedValue('offline') });

      const result = await client.invokeRpc(
        { deviceId: 'device-1', userId: 'user-1' },
        { method: 'initWorkspace' },
      );

      expect(result).toEqual({ error: 'offline', success: false });
    });

    it('defaults success to false when the field is missing', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ data: {} }), ok: true });

      const result = await client.invokeRpc(
        { deviceId: 'device-1', userId: 'user-1' },
        { method: 'initWorkspace' },
      );

      expect(result.success).toBe(false);
    });
  });

  describe('tunnel registry', () => {
    it('creates a tunnel and folds the hostname into the registration', async () => {
      mockFetch({
        json: vi.fn().mockResolvedValue({
          hostname: '3000--abcdefgh.lobe.sh',
          registration: {
            createdAt: 1,
            createdBy: 'user-1',
            deviceId: 'device-1',
            port: 3000,
            principal: 'user:user-1',
            slug: 'abcdefgh',
          },
        }),
        ok: true,
      });

      const result = await client.createTunnel({
        createdBy: 'user-1',
        deviceId: 'device-1',
        port: 3000,
        principal: 'user:user-1',
      });

      expect(result).toMatchObject({ hostname: '3000--abcdefgh.lobe.sh', slug: 'abcdefgh' });
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/admin/tunnels',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('surfaces a rejected creation instead of returning a broken link', async () => {
      mockFetch({ ok: false, status: 400, text: vi.fn().mockResolvedValue('INVALID_PORT') });

      await expect(
        client.createTunnel({
          createdBy: 'user-1',
          deviceId: 'device-1',
          port: 3000,
          principal: 'user:user-1',
        }),
      ).rejects.toThrow('INVALID_PORT');
    });

    it('lists tunnels for one principal', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ tunnels: [{ slug: 'abcdefgh' }] }), ok: true });

      const result = await client.listTunnels('workspace:ws-1');

      expect(result).toEqual([{ slug: 'abcdefgh' }]);
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/admin/tunnels?principal=workspace%3Aws-1',
        expect.objectContaining({
          headers: { Authorization: 'Bearer test-service-token' },
          method: 'GET',
        }),
      );
    });

    it('treats an unknown slug as absent, not as an error', async () => {
      mockFetch({ ok: false, status: 404 });
      expect(await client.resolveTunnel('zzzzzzzz')).toBeUndefined();

      mockFetch({ ok: false, status: 404 });
      expect(await client.revokeTunnel('zzzzzzzz')).toBe(false);
    });

    it('revokes a tunnel', async () => {
      mockFetch({ json: vi.fn().mockResolvedValue({ success: true }), ok: true });

      expect(await client.revokeTunnel('abcdefgh')).toBe(true);
      expect(fetch).toHaveBeenCalledWith(
        'https://gateway.test.com/api/admin/tunnels/abcdefgh',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('raises a gateway failure rather than reporting an empty list', async () => {
      mockFetch({ ok: false, status: 500 });
      await expect(client.listTunnels('user:user-1')).rejects.toThrow('responded 500');
    });
  });
});
