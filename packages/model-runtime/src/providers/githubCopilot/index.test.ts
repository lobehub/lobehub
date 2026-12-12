// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as chatCompletionsMessages from '../../core/protocols/openaiChatCompletions/messages';
import * as responsesInputs from '../../core/protocols/openaiResponses/inputs';
import { isResponsesAPIModel } from '../openai/modelId';
import { LobeGithubCopilotAI } from './index';

// Mock console.error to avoid polluting test output
vi.spyOn(console, 'error').mockImplementation(() => {});

// Mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe('LobeGithubCopilotAI', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockFetch.mockReset();
  });

  describe('image payload conversion', () => {
    it('should force image base64 conversion in responses mode', async () => {
      const convertResponseInputsSpy = vi
        .spyOn(responsesInputs, 'convertOpenAIResponseInputs')
        .mockRejectedValue({ status: 400 });

      const futureTime = Date.now() + 600_000;
      const instance = new LobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'gpt-5.1-codex-mini',
        } as any),
      ).rejects.toBeDefined();

      expect(convertResponseInputsSpy).toHaveBeenCalledWith(expect.any(Array), {
        forceImageBase64: true,
        reasoningSignatureScope: {
          fingerprint: expect.stringMatching(/^[\da-f]{32}$/),
        },
        strictToolPairing: true,
      });
    });

    it('should force image base64 conversion in chat completions mode', async () => {
      const convertMessagesSpy = vi
        .spyOn(chatCompletionsMessages, 'convertOpenAIMessages')
        .mockRejectedValue({ status: 400 });

      const futureTime = Date.now() + 600_000;
      const instance = new LobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'gpt-4o',
        } as any),
      ).rejects.toBeDefined();

      expect(convertMessagesSpy).toHaveBeenCalledWith(expect.any(Array), {
        forceImageBase64: true,
        thoughtSignatureScope: {
          fingerprint: expect.stringMatching(/^[\da-f]{32}$/),
        },
      });
    });

    it('should bind signature scopes to the Copilot account', async () => {
      const convertMessagesSpy = vi
        .spyOn(chatCompletionsMessages, 'convertOpenAIMessages')
        .mockRejectedValue({ status: 400 });
      const futureTime = Date.now() + 600_000;

      for (const oauthAccessToken of ['ghu_account_a', 'ghu_account_b']) {
        const instance = new LobeGithubCopilotAI({
          bearerToken: 'cached-bearer-token',
          bearerTokenExpiresAt: futureTime,
          oauthAccessToken,
        });

        await expect(
          instance.chat({
            messages: [{ content: 'hello', role: 'user' }],
            model: 'gpt-4o',
          } as any),
        ).rejects.toBeDefined();
      }

      const fingerprints = convertMessagesSpy.mock.calls.map(
        ([, options]) => options?.thoughtSignatureScope?.fingerprint,
      );
      expect(fingerprints[0]).toMatch(/^[\da-f]{32}$/);
      expect(fingerprints[1]).toMatch(/^[\da-f]{32}$/);
      expect(fingerprints[0]).not.toBe(fingerprints[1]);
      expect(fingerprints).not.toContain('ghu_account_a');
      expect(fingerprints).not.toContain('ghu_account_b');
    });
  });

  describe('constructor', () => {
    it('should throw error if no token is provided', () => {
      expect(() => new LobeGithubCopilotAI({})).toThrow();
    });

    it('should accept apiKey as PAT', () => {
      const instance = new LobeGithubCopilotAI({ apiKey: 'ghp_test_pat' });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });

    it('should accept oauthAccessToken', () => {
      const instance = new LobeGithubCopilotAI({ oauthAccessToken: 'ghu_test_oauth' });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });

    it('should use cached bearer token if still valid', () => {
      const futureTime = Date.now() + 600_000; // 10 minutes from now
      const instance = new LobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_test_oauth',
      });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });

    it('should not use cached bearer token if expired', () => {
      const pastTime = Date.now() - 600_000; // 10 minutes ago
      const instance = new LobeGithubCopilotAI({
        apiKey: 'ghp_fallback',
        bearerToken: 'expired-bearer-token',
        bearerTokenExpiresAt: pastTime,
      });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });

    it('should prefer oauthAccessToken over apiKey', () => {
      const instance = new LobeGithubCopilotAI({
        apiKey: 'ghp_pat',
        oauthAccessToken: 'ghu_oauth',
      });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });
  });

  describe('models', () => {
    it('should fetch available models successfully', async () => {
      // Mock token exchange
      mockFetch.mockResolvedValueOnce({
        json: () =>
          Promise.resolve({
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token: 'bearer-token-123',
          }),
        ok: true,
        status: 200,
      });

      // Mock models endpoint
      mockFetch.mockResolvedValueOnce({
        json: () =>
          Promise.resolve({
            data: [
              { id: 'gpt-4o', name: 'GPT-4o' },
              { id: 'claude-3.5-sonnet', name: 'Claude 3.5 Sonnet' },
            ],
          }),
        ok: true,
        status: 200,
      });

      const instance = new LobeGithubCopilotAI({ apiKey: 'ghp_test' });
      const models = await instance.models();

      expect(models).toHaveLength(2);
      expect(models[0]).toMatchObject({
        displayName: 'GPT-4o',
        enabled: true,
        id: 'gpt-4o',
        type: 'chat',
      });
      expect(models[1]).toMatchObject({
        displayName: 'Claude 3.5 Sonnet',
        enabled: true,
        id: 'claude-3.5-sonnet',
        type: 'chat',
      });
    });

    it('should use cached bearer token for models request', async () => {
      const futureTime = Date.now() + 600_000;

      // Mock models endpoint only (no token exchange needed)
      mockFetch.mockResolvedValueOnce({
        json: () =>
          Promise.resolve({
            data: [{ id: 'gpt-4o', name: 'GPT-4o' }],
          }),
        ok: true,
        status: 200,
      });

      const instance = new LobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      const models = await instance.models();

      // Should only call fetch once for models (no token exchange)
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.githubcopilot.com/models',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer cached-bearer-token',
          }),
        }),
      );
      expect(models).toHaveLength(1);
    });

    it('should handle empty models response', async () => {
      // Mock token exchange
      mockFetch.mockResolvedValueOnce({
        json: () =>
          Promise.resolve({
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            token: 'bearer-token-123',
          }),
        ok: true,
        status: 200,
      });

      // Mock empty models response
      mockFetch.mockResolvedValueOnce({
        json: () => Promise.resolve({}),
        ok: true,
        status: 200,
      });

      const instance = new LobeGithubCopilotAI({ apiKey: 'ghp_test' });
      const models = await instance.models();

      expect(models).toEqual([]);
    });

    it('should throw regular Error when models request fails', async () => {
      mockFetch.mockResolvedValueOnce({
        json: () => Promise.resolve({ error: { message: 'Copilot access denied' } }),
        ok: false,
        status: 403,
      });

      const instance = new LobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      });

      try {
        await instance.models();
        expect.fail('Expected models() to reject');
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('GitHub Copilot models API request failed');
        expect((error as Error).cause).toEqual({ status: 403 });
        expect((error as Error & { errorType?: string }).errorType).toBeUndefined();
      }
    });

    it('should throw runtime payload when token exchange fails before models request', async () => {
      mockFetch.mockResolvedValueOnce({
        json: () => Promise.resolve({}),
        ok: false,
        status: 403,
      });

      const instance = new LobeGithubCopilotAI({ apiKey: 'ghp_models_denied' });

      try {
        await instance.models();
        expect.fail('Expected models() to reject');
      } catch (error) {
        expect(error).toEqual({
          error: { message: 'No GitHub Copilot subscription or access denied' },
          errorType: 'PermissionDenied',
        });
      }
    });
  });

  describe('error handling in constructor', () => {
    it('should throw runtime payload when no credentials provided', () => {
      try {
        new LobeGithubCopilotAI({});
        expect.fail('Should have thrown');
      } catch (error: any) {
        expect(error).toEqual({
          error: { message: 'GitHub Personal Access Token or OAuth token is required' },
          errorType: 'InvalidGithubCopilotToken',
        });
      }
    });
  });

  describe('baseURL', () => {
    it('should have correct base URL', () => {
      const instance = new LobeGithubCopilotAI({ apiKey: 'test' });
      expect(instance.baseURL).toBe('https://api.githubcopilot.com');
    });
  });

  describe('responses api routing', () => {
    it('should detect parsed codex mini models as responses api models', () => {
      expect(isResponsesAPIModel('gpt-5.1-codex-mini')).toBe(true);
    });

    it('should not treat gpt-4o as responses-only model', () => {
      expect(isResponsesAPIModel('gpt-4o')).toBe(false);
    });

    it('should convert chat completion tool to responses tool', () => {
      const instance = new LobeGithubCopilotAI({ apiKey: 'ghp_test' });
      const chatTool = {
        function: {
          description: 'Get weather',
          name: 'get_weather',
          parameters: {
            properties: {
              city: { type: 'string' },
            },
            type: 'object',
          },
        },
        type: 'function',
      };

      const responseTool = (instance as any).convertChatCompletionToolToResponseTool(chatTool);

      expect(responseTool).toEqual({
        description: 'Get weather',
        name: 'get_weather',
        parameters: {
          properties: {
            city: { type: 'string' },
          },
          type: 'object',
        },
        type: 'function',
      });
    });

    it('should map verbosity to responses text.verbosity', async () => {
      vi.resetModules();

      const responsesCreateMock = vi.fn().mockRejectedValue({ status: 500 });

      vi.doMock('openai', () => {
        return {
          default: class MockOpenAI {
            responses = {
              create: responsesCreateMock,
            };
          },
        };
      });

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'gpt-5.1-codex-mini',
          verbosity: 'high',
        } as any),
      ).rejects.toBeDefined();

      expect(responsesCreateMock).toHaveBeenCalledTimes(1);

      const payload = responsesCreateMock.mock.calls[0][0];
      expect(payload.text).toEqual({ verbosity: 'high' });
      expect(payload.verbosity).toBeUndefined();

      vi.doUnmock('openai');
    });
  });

  describe('debug env flags', () => {
    it('should enable chat completion request debug with DEBUG_GITHUBCOPILOT_CHAT_COMPLETION', async () => {
      vi.resetModules();

      const chatCompletionCreateMock = vi.fn().mockRejectedValue({ status: 500 });

      vi.doMock('openai', () => {
        return {
          default: class MockOpenAI {
            chat = {
              completions: {
                create: chatCompletionCreateMock,
              },
            };

            responses = {
              create: vi.fn(),
            };
          },
        };
      });

      process.env.DEBUG_GITHUBCOPILOT_CHAT_COMPLETION = '1';
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'gpt-4o',
        } as any),
      ).rejects.toBeDefined();

      expect(chatCompletionCreateMock).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith('[requestPayload]');

      delete process.env.DEBUG_GITHUBCOPILOT_CHAT_COMPLETION;
      vi.doUnmock('openai');
    });

    it('should enable responses request debug with DEBUG_GITHUBCOPILOT_RESPONSES', async () => {
      vi.resetModules();

      const responsesCreateMock = vi.fn().mockRejectedValue({ status: 500 });

      vi.doMock('openai', () => {
        return {
          default: class MockOpenAI {
            chat = {
              completions: {
                create: vi.fn(),
              },
            };

            responses = {
              create: responsesCreateMock,
            };
          },
        };
      });

      process.env.DEBUG_GITHUBCOPILOT_RESPONSES = '1';
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'gpt-5.1-codex-mini',
        } as any),
      ).rejects.toBeDefined();

      expect(responsesCreateMock).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith('[requestPayload]');

      delete process.env.DEBUG_GITHUBCOPILOT_RESPONSES;
      vi.doUnmock('openai');
    });
  });

  describe('anthropic mode for claude models', () => {
    it('should route claude models to anthropic messages API', async () => {
      vi.resetModules();

      const openAIChatCreateMock = vi.fn().mockRejectedValue({ status: 500 });
      const openAIResponsesCreateMock = vi.fn().mockRejectedValue({ status: 500 });
      const anthropicMessagesCreateMock = vi.fn().mockRejectedValue({ status: 500 });
      const anthropicCtorSpy = vi.fn();

      vi.doMock('openai', () => {
        return {
          default: class MockOpenAI {
            chat = {
              completions: {
                create: openAIChatCreateMock,
              },
            };

            responses = {
              create: openAIResponsesCreateMock,
            };
          },
        };
      });

      vi.doMock('@anthropic-ai/sdk', () => {
        return {
          default: class MockAnthropic {
            messages = {
              create: anthropicMessagesCreateMock,
            };

            constructor(options: any) {
              anthropicCtorSpy(options);
            }
          },
        };
      });

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'claude-3.7-sonnet',
        } as any),
      ).rejects.toBeDefined();

      expect(anthropicMessagesCreateMock).toHaveBeenCalledTimes(1);
      expect(openAIChatCreateMock).not.toHaveBeenCalled();
      expect(openAIResponsesCreateMock).not.toHaveBeenCalled();

      expect(anthropicCtorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          baseURL: 'https://api.githubcopilot.com',
          defaultHeaders: expect.objectContaining({
            'Authorization': 'Bearer cached-bearer-token',
            'Copilot-Integration-Id': 'vscode-chat',
            'anthropic-version': '2023-06-01',
          }),
        }),
      );

      vi.doUnmock('openai');
      vi.doUnmock('@anthropic-ai/sdk');
    });

    it('should preserve explicit thinking and effort for claude models', async () => {
      vi.resetModules();

      const anthropicMessagesCreateMock = vi.fn().mockRejectedValue({ status: 500 });

      vi.doMock('@anthropic-ai/sdk', () => {
        return {
          default: class MockAnthropic {
            messages = {
              create: anthropicMessagesCreateMock,
            };
          },
        };
      });

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          effort: 'high',
          messages: [{ content: 'hello', role: 'user' }],
          model: 'claude-3.7-sonnet',
          thinking: { budget_tokens: 2048, type: 'enabled' },
        } as any),
      ).rejects.toBeDefined();

      const payload = anthropicMessagesCreateMock.mock.calls[0][0];

      expect(payload.output_config).toEqual({ effort: 'high' });
      expect(payload.thinking).toEqual(
        expect.objectContaining({
          budget_tokens: 2048,
          type: 'enabled',
        }),
      );

      vi.doUnmock('@anthropic-ai/sdk');
    });

    it('should map reasoning_effort to output_config.effort for claude models', async () => {
      vi.resetModules();

      const anthropicMessagesCreateMock = vi.fn().mockRejectedValue({ status: 500 });

      vi.doMock('@anthropic-ai/sdk', () => {
        return {
          default: class MockAnthropic {
            messages = {
              create: anthropicMessagesCreateMock,
            };
          },
        };
      });

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: Date.now() + 600_000,
        oauthAccessToken: 'ghu_oauth',
      });

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'claude-opus-4.6',
          reasoning_effort: 'low',
        } as any),
      ).rejects.toBeDefined();

      const payload = anthropicMessagesCreateMock.mock.calls[0][0];

      expect(payload.output_config).toEqual({ effort: 'low' });
      expect(payload).not.toHaveProperty('reasoning_effort');

      vi.doUnmock('@anthropic-ai/sdk');
    });

    it('should price claude responses at the cache ttl that was sent', async () => {
      vi.resetModules();

      const anthropicMessagesCreateMock = vi.fn().mockResolvedValue({
        tee: () => [new ReadableStream(), new ReadableStream()],
      });
      const anthropicStreamMock = vi.fn(() => new ReadableStream());

      vi.doMock('@anthropic-ai/sdk', () => {
        return {
          default: class MockAnthropic {
            messages = {
              create: anthropicMessagesCreateMock,
            };
          },
        };
      });
      vi.doMock('../../core/protocols/anthropicMessages/stream', async (importOriginal) => ({
        ...(await importOriginal<Record<string, unknown>>()),
        AnthropicStream: anthropicStreamMock,
      }));
      vi.doMock('../../utils/getModelPricing', () => ({
        getModelPricing: vi.fn().mockResolvedValue(undefined),
      }));

      const { LobeGithubCopilotAI: ReloadedLobeGithubCopilotAI } = await import('./index');

      const futureTime = Date.now() + 600_000;
      const instance = new ReloadedLobeGithubCopilotAI({
        bearerToken: 'cached-bearer-token',
        bearerTokenExpiresAt: futureTime,
        oauthAccessToken: 'ghu_oauth',
      });

      await instance.chat({
        contextCachingTTL: '1h',
        messages: [
          { content: 'You are a helpful assistant', role: 'system' },
          { content: 'hello', role: 'user' },
        ],
        model: 'claude-opus-5',
      } as any);

      const payload = anthropicMessagesCreateMock.mock.calls[0][0];

      expect(payload.system[0].cache_control).toEqual({ ttl: '1h', type: 'ephemeral' });
      expect(anthropicStreamMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          payload: expect.objectContaining({ pricingOptions: { lookupParams: { ttl: '1h' } } }),
        }),
      );

      vi.doUnmock('@anthropic-ai/sdk');
      vi.doUnmock('../../core/protocols/anthropicMessages/stream');
      vi.doUnmock('../../utils/getModelPricing');
    });
  });
});
