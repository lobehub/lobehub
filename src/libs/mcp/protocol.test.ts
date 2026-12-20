// @vitest-environment node
import { getEventListeners } from 'node:events';

import { Client } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  describeMcpSession,
  expandResource,
  inspectMcp,
  type McpInspection,
  mcpInspectionSchema,
} from './protocol';
import { mcpTasksExtension } from './tasks';

const connector = { name: 'notes', type: 'http', url: 'https://notes.invalid/mcp' } as const;
const policy = { apps: true, elicitation: true, events: true, tasks: true };
const uri = 'doc://notes/current';
const template = 'doc://notes/{language}/{title}/{language}';
const watch = { kind: 'watch', resource: { uri }, timeoutMs: 1500 } as const;

// Keep the SDK's method signatures but never open a transport.
function session(caps: ReturnType<Client['getServerCapabilities']>, modern = true) {
  const client = new Client({ name: connector.name, version: '1' });
  vi.spyOn(client, 'getServerCapabilities').mockReturnValue(caps);
  vi.spyOn(client, 'getProtocolEra').mockReturnValue(modern ? 'modern' : 'legacy');
  vi.spyOn(client, 'getNegotiatedProtocolVersion').mockReturnValue(
    modern ? '2026-07-28' : '2025-11-25',
  );
  return client;
}

function inspect(client: Client, query: McpInspection, signal = new AbortController().signal) {
  return inspectMcp(client, connector, policy, query, signal);
}

describe('MCP inspection capabilities', () => {
  it('does not interpret unfinished discovery as permission or an unsupported feature', async () => {
    const client = session({ resources: {} });
    vi.mocked(client.getNegotiatedProtocolVersion).mockReturnValue(undefined);
    const list = vi.spyOn(client, 'listResources');
    await expect(inspect(client, { kind: 'catalog' })).resolves.toMatchObject({
      resources: [],
      session: { features: { resources: { status: 'unverified' } } },
    });
    await expect(inspect(client, { kind: 'resource', resource: { uri } })).rejects.toThrow();
    expect(list).not.toHaveBeenCalled();
  });

  it('requires both the modern tasks extension and a host able to continue the action', () => {
    const capabilities = { extensions: { [mcpTasksExtension]: {} }, tools: {} };
    const modern = session(capabilities);
    const legacy = session(capabilities, false);
    expect(describeMcpSession(modern, connector, policy).features.tasks.status).toBe('supported');
    expect(describeMcpSession(legacy, connector, policy).features.tasks.status).toBe('unavailable');
    const restricted = describeMcpSession(modern, connector, {
      ...policy,
      tasks: false,
      apps: false,
    });
    expect(restricted.features).toMatchObject({
      tasks: { status: 'disabledByPolicy' },
      apps: { status: 'disabledByPolicy' },
      tools: { status: 'supported' },
      prompts: { status: 'unavailable' },
    });
  });
});

describe('bounded MCP references', () => {
  it('accepts one exact resource selector and a bounded, integral watch duration', () => {
    const accepts = (input: unknown) => mcpInspectionSchema.safeParse(input).success;
    for (const timeoutMs of [10, 15_000]) expect(accepts({ ...watch, timeoutMs })).toBe(true);
    for (const timeoutMs of [9, 10.5, 15_001]) expect(accepts({ ...watch, timeoutMs })).toBe(false);
    expect(accepts({ ...watch, resource: { uri, uriTemplate: template, values: {} } })).toBe(false);
  });

  it('encodes repeated multilingual segments and enforces the expanded URI limit', () => {
    expect(expandResource(template, { language: '中文', title: '笔记 1' })).toBe(
      'doc://notes/%E4%B8%AD%E6%96%87/%E7%AC%94%E8%AE%B0%201/%E4%B8%AD%E6%96%87',
    );
    expect(() => expandResource(template, { language: '中'.repeat(250), title: 'x' })).toThrow();
  });

  it('refreshes each template page and stops completing a variable once the template is removed', async () => {
    const client = session({ completions: {}, resources: {} });
    const list = vi
      .spyOn(client, 'listResourceTemplates')
      .mockResolvedValueOnce({ resourceTemplates: [], nextCursor: 'page-two' })
      .mockResolvedValueOnce({ resourceTemplates: [{ name: 'note', uriTemplate: template }] })
      .mockResolvedValue({ resourceTemplates: [] });
    const complete = vi.spyOn(client, 'complete').mockResolvedValue({
      completion: { values: ['中文'], hasMore: true },
    });
    const query = {
      kind: 'complete',
      ref: { type: 'ref/resource', uri: template },
      argument: { name: 'language', value: '中' },
    } as const;
    const signal = new AbortController().signal;
    await expect(inspect(client, query, signal)).resolves.toMatchObject({
      values: ['中文'],
      hasMore: true,
      source: { identifier: 'notes', trust: 'content' },
    });
    expect(list).toHaveBeenCalledWith({ cursor: 'page-two' }, { signal, cacheMode: 'refresh' });
    await expect(inspect(client, query)).rejects.toThrow();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('does not read a resource found on a partial page when the rest of the catalog fails', async () => {
    const client = session({ resources: {} });
    vi.spyOn(client, 'listResources')
      .mockResolvedValueOnce({ resources: [{ name: 'note', uri }], nextCursor: 'next' })
      .mockRejectedValueOnce(new Error('catalog interrupted'));
    const read = vi.spyOn(client, 'readResource');
    await expect(inspect(client, { kind: 'resource', resource: { uri } })).rejects.toThrow(
      'catalog interrupted',
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('accepts a full MiB of serialized content and refuses an extra UTF-8 byte without truncating', async () => {
    const client = session({ resources: {} });
    vi.spyOn(client, 'listResources').mockResolvedValue({ resources: [{ name: 'note', uri }] });
    const remaining = 1024 * 1024 - Buffer.byteLength(JSON.stringify([{ uri, text: '' }]));
    const text = '中'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
    vi.spyOn(client, 'readResource')
      .mockResolvedValueOnce({ contents: [{ uri, text }] })
      .mockResolvedValueOnce({ contents: [{ uri, text: text + 'x' }] });
    const query = { kind: 'resource', resource: { uri } } as const;
    await expect(inspect(client, query)).resolves.toMatchObject({ contents: [{ text }] });
    await expect(inspect(client, query)).rejects.toThrow('byte limit');
  });
});

describe('one-shot MCP subscriptions', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function subscriber(modern = true) {
    const client = session({ resources: { subscribe: true } }, modern);
    vi.spyOn(client, 'listResources').mockResolvedValue({ resources: [{ name: 'note', uri }] });
    return client;
  }

  function heldWatch(signal?: AbortSignal) {
    const client = subscriber();
    const handlers = vi.spyOn(client, 'setNotificationHandler');
    const ack = Promise.withResolvers<Awaited<ReturnType<Client['listen']>>>();
    const close = vi.fn(async () => {});
    const listen = vi.spyOn(client, 'listen').mockReturnValue(ack.promise);
    const settled = vi.fn();
    void inspect(client, watch, signal).then(settled, settled);

    return {
      acknowledge: () =>
        ack.resolve({
          closed: new Promise<never>(() => {}),
          close,
          honoredFilter: { resourceSubscriptions: [uri] },
        }),
      changed(target: string) {
        const method = 'notifications/resources/updated';
        const handler: unknown = handlers.mock.calls.findLast(([name]) => name === method)?.[1];
        if (typeof handler === 'function') handler({ method, params: { uri: target } });
      },
      close,
      listen,
      settled,
    };
  }

  it('only accepts matching changes delivered after the subscription was acknowledged', async () => {
    vi.useFakeTimers();
    const { acknowledge, changed, close, listen, settled } = heldWatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(listen).toHaveBeenCalledTimes(1);
    changed(uri);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    changed('doc://notes/other');
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    changed(uri);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ reason: 'changed', uri }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(['expired', 'aborted'])(
    'closes a late modern acknowledgement once when the watch has %s',
    async (reason) => {
      vi.useFakeTimers();
      // Simulate a transport that ignores cancellation and returns a handle anyway.
      const caller = new AbortController();
      const { acknowledge, close, listen, settled } = heldWatch(caller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(listen).toHaveBeenCalledTimes(1);
      if (reason === 'aborted') caller.abort();
      await vi.advanceTimersByTimeAsync(reason === 'expired' ? watch.timeoutMs : 0);
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ reason, uri }));
      expect(close).not.toHaveBeenCalled();
      acknowledge();
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('closes a subscription that did not acknowledge the requested URI', async () => {
    const client = subscriber();
    const close = vi.fn(async () => {});
    vi.spyOn(client, 'listen').mockResolvedValue({
      closed: Promise.resolve('graceful'),
      close,
      honoredFilter: { resourceSubscriptions: ['doc://notes/other'] },
    });
    await expect(inspect(client, watch)).rejects.toThrow('scope');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(['modern', 'legacy'])(
    'aborts an unacknowledged %s handshake at the watch deadline',
    async (era) => {
      vi.useFakeTimers();
      const client = subscriber(era === 'modern');
      const caller = new AbortController();
      const previousClose = vi.fn();
      client.onclose = previousClose;
      const unsubscribe = vi.spyOn(client, 'unsubscribeResource').mockResolvedValue({});
      const remove = vi.spyOn(client, 'removeNotificationHandler');
      let handshake: AbortSignal | undefined;
      const hold = (_params: unknown, options?: { signal?: AbortSignal }) => {
        handshake = options?.signal;
        return new Promise<never>((_, reject) => {
          handshake?.addEventListener('abort', () => reject(handshake?.reason), { once: true });
        });
      };
      vi.spyOn(client, 'listen').mockImplementation(hold);
      vi.spyOn(client, 'subscribeResource').mockImplementation(hold);
      const settled = vi.fn();
      void inspect(client, watch, caller.signal).then(settled, settled);
      await vi.advanceTimersByTimeAsync(watch.timeoutMs - 1);
      expect(handshake?.aborted).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(handshake?.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(false);
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ invalidated: true, reason: 'expired', uri }),
      );
      expect(unsubscribe).not.toHaveBeenCalled();
      expect(client.onclose).toBe(previousClose);
      expect(getEventListeners(caller.signal, 'abort')).toEqual([]);
      expect(remove).toHaveBeenCalledWith('notifications/resources/updated');
      expect(remove).toHaveBeenCalledWith('notifications/resources/list_changed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['expired', 'aborted', 'disconnected'])(
    'releases an acknowledged watch when %s',
    async (reason) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const client = subscriber();
      const close = vi.fn(async () => {});
      const listen = vi.spyOn(client, 'listen').mockResolvedValue({
        closed:
          reason === 'disconnected' ? Promise.resolve('remote') : new Promise<never>(() => {}),
        close,
        honoredFilter: { resourceSubscriptions: [uri] },
      });
      const pending = inspect(client, watch, controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(listen).toHaveBeenCalledWith(
        { resourceSubscriptions: [uri] },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      if (reason === 'aborted') controller.abort();
      if (reason === 'expired') await vi.advanceTimersByTimeAsync(watch.timeoutMs);
      await expect(pending).resolves.toMatchObject({ reason, invalidated: true, uri });
      expect(close).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
