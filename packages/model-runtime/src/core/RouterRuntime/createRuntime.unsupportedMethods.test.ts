import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LobeRuntimeAI } from '../BaseAI';
import { createRouterRuntime } from './createRuntime';

describe('RouterRuntime option unsupportedMethods', () => {
  afterEach(() => vi.restoreAllMocks());

  it('skips options that mark generateObject unsupported and routes directly to the next channel', async () => {
    const receivedOptions: Record<string, any>[] = [];
    const generateObjectCalls: string[] = [];

    class RecordingRuntime implements LobeRuntimeAI {
      private apiKey: string;

      constructor(options: Record<string, any>) {
        receivedOptions.push(options);
        this.apiKey = options.apiKey;
      }

      chat = vi.fn(async () => new Response(this.apiKey));

      generateObject = vi.fn(async () => {
        generateObjectCalls.push(this.apiKey);
        return { ok: true, source: this.apiKey };
      });
    }

    const onRouteAttempt = vi.fn();
    const sortRouterOptions = vi.fn(({ options }) => options);

    const Runtime = createRouterRuntime({
      id: 'test-runtime',
      onRouteAttempt,
      routers: [
        {
          apiType: 'openai',
          id: 'test-router',
          models: ['test-model'],
          options: [
            {
              apiKey: 'primary-key',
              id: 'primary',
              unsupportedMethods: ['generateObject'],
            },
            { apiKey: 'fallback-1-key', id: 'fallback-1' },
            { apiKey: 'fallback-2-key', id: 'fallback-2' },
          ],
          runtime: RecordingRuntime as any,
        },
      ],
      sortRouterOptions,
    });

    const runtime = new Runtime();
    const result = await runtime.generateObject({
      messages: [{ content: 'Return JSON', role: 'user' }],
      model: 'test-model',
      schema: { name: 'ping', schema: { properties: { ok: { type: 'boolean' } }, type: 'object' } },
    });

    expect(result).toEqual({ ok: true, source: 'fallback-1-key' });
    expect(generateObjectCalls).toEqual(['fallback-1-key']);
    expect(sortRouterOptions).toHaveBeenCalledTimes(1);
    expect(sortRouterOptions.mock.calls[0][0].options.map((option: any) => option.id)).toEqual([
      'fallback-1',
      'fallback-2',
    ]);
    expect(onRouteAttempt).toHaveBeenCalledTimes(1);
    expect(onRouteAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'fallback-1', success: true }),
    );
    expect(receivedOptions[0]).not.toHaveProperty('unsupportedMethods');
  });

  it('still uses the primary option for supported methods and strips unsupportedMethods from SDK options', async () => {
    const receivedOptions: Record<string, any>[] = [];

    class RecordingRuntime implements LobeRuntimeAI {
      private apiKey: string;

      constructor(options: Record<string, any>) {
        receivedOptions.push(options);
        this.apiKey = options.apiKey;
      }

      chat = vi.fn(async () => new Response(this.apiKey));
    }

    const Runtime = createRouterRuntime({
      id: 'test-runtime',
      routers: [
        {
          apiType: 'openai',
          id: 'test-router',
          models: ['test-model'],
          options: [
            {
              apiKey: 'primary-key',
              id: 'primary',
              unsupportedMethods: ['generateObject'],
            },
            { apiKey: 'fallback-1-key', id: 'fallback-1' },
          ],
          runtime: RecordingRuntime as any,
        },
      ],
    });

    const res = await new Runtime().chat({
      messages: [{ content: 'hi', role: 'user' }],
      model: 'test-model',
    });

    expect(await res.text()).toBe('primary-key');
    expect(receivedOptions).toHaveLength(1);
    expect(receivedOptions[0]).not.toHaveProperty('unsupportedMethods');
  });

  it('never falls back to an excluded option even when all eligible options fail', async () => {
    const calledKeys: string[] = [];

    class FailingRuntime implements LobeRuntimeAI {
      private apiKey: string;

      constructor(options: Record<string, any>) {
        this.apiKey = options.apiKey;
      }

      generateObject = vi.fn(async () => {
        calledKeys.push(this.apiKey);
        throw new Error(`failed:${this.apiKey}`);
      });
    }

    const Runtime = createRouterRuntime({
      id: 'test-runtime',
      routers: [
        {
          apiType: 'openai',
          id: 'test-router',
          models: ['test-model'],
          options: [
            {
              apiKey: 'primary-key',
              id: 'primary',
              unsupportedMethods: ['generateObject'],
            },
            { apiKey: 'fallback-1-key', id: 'fallback-1' },
          ],
          runtime: FailingRuntime as any,
        },
      ],
    });

    await expect(
      new Runtime().generateObject({
        messages: [{ content: 'Return JSON', role: 'user' }],
        model: 'test-model',
      }),
    ).rejects.toThrow('failed:fallback-1-key');

    expect(calledKeys).toEqual(['fallback-1-key']);
  });

  it('throws CapabilityNotSupported when every option excludes the requested method', async () => {
    const generateObject = vi.fn();

    class DummyRuntime implements LobeRuntimeAI {
      generateObject = generateObject;
    }

    const Runtime = createRouterRuntime({
      id: 'test-runtime',
      routers: [
        {
          apiType: 'openai',
          id: 'single-channel',
          models: ['test-model'],
          options: [
            {
              apiKey: 'primary-key',
              id: 'primary',
              unsupportedMethods: ['generateObject'],
            },
          ],
          runtime: DummyRuntime as any,
        },
      ],
    });

    await expect(
      new Runtime().generateObject({
        messages: [{ content: 'Return JSON', role: 'user' }],
        model: 'test-model',
      }),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.CapabilityNotSupported,
      provider: 'test-runtime',
    });
    expect(generateObject).not.toHaveBeenCalled();
  });
});
