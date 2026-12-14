import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import {
  afterResponse,
  requestCookies,
  requestHeaders,
  requestScope,
  runWithRequestScope,
} from './requestScope';

const createApp = () => new Hono().use('*', requestScope());

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

describe('requestHeaders', () => {
  it('returns the current request headers inside a handler', async () => {
    const app = createApp().get('/probe', (c) => c.text(requestHeaders().get('x-probe') ?? ''));

    const response = await app.request('/probe', { headers: { 'x-probe': 'ok' } });

    expect(await response.text()).toBe('ok');
  });

  it('throws outside a request scope', () => {
    expect(() => requestHeaders()).toThrow('`requestHeaders` was called outside a request scope');
  });
});

describe('requestCookies', () => {
  it('parses the request cookies', async () => {
    const app = createApp().get('/cookie', (c) => c.json(Object.fromEntries(requestCookies())));

    const response = await app.request('/cookie', { headers: { cookie: 'a=1; b=x%20y' } });

    expect(await response.json()).toEqual({ a: '1', b: 'x y' });
  });
});

describe('afterResponse', () => {
  it('runs the task only after the response was produced', async () => {
    const task = vi.fn();
    const app = createApp().get('/after', (c) => {
      afterResponse(task);
      return c.text('sent');
    });

    const response = await app.request('/after');

    expect(await response.text()).toBe('sent');
    expect(task).not.toHaveBeenCalled();
    await nextTick();
    await nextTick();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs immediately when no request scope exists', async () => {
    const task = vi.fn();

    afterResponse(task);
    await nextTick();

    expect(task).toHaveBeenCalledTimes(1);
  });

  it('defers tasks scheduled inside runWithRequestScope until the scope is drained by the caller', async () => {
    const task = vi.fn();

    runWithRequestScope(new Request('http://localhost/'), () => afterResponse(task));
    await nextTick();

    expect(task).not.toHaveBeenCalled();
  });

  it('keeps a failing task from rejecting the request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp().get('/fail', (c) => {
      afterResponse(() => {
        throw new Error('boom');
      });
      return c.text('ok');
    });

    expect(await (await app.request('/fail')).text()).toBe('ok');
    await nextTick();
    await nextTick();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
