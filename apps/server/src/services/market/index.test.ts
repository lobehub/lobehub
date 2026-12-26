// @vitest-environment node
import { CacheRevalidate, CacheTag } from '@lobechat/types';
import { MarketSDK } from '@lobehub/market-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { generateTrustedClientToken, getTrustedClientTokenForSession } from '@/libs/trusted-client';

import {
  extractAccessToken,
  LOBEHUB_SKILL_DISCOVERY_CONCURRENCY,
  LOBEHUB_SKILL_DISCOVERY_TIMEOUT_MS,
  MarketService,
} from './index';

// Mock dependencies before importing the module under test
vi.mock('@lobehub/market-sdk', () => {
  const MarketSDK = vi.fn(function () {
    return {
      agentGroups: {
        getAgentGroupDetail: vi.fn(),
        getAgentGroupList: vi.fn(),
      },
      agents: {
        createEvent: vi.fn(),
        getAgentDetail: vi.fn(),
        getAgentList: vi.fn(),
        increaseInstallCount: vi.fn(),
      },
      auth: {
        exchangeOAuthToken: vi.fn(),
        getOAuthHandoff: vi.fn(),
        getUserInfo: vi.fn(),
      },
      connect: {
        authorize: vi.fn(),
        getHealth: vi.fn(),
        getStatus: vi.fn(),
        listConnections: vi.fn(),
        revoke: vi.fn(),
      },
      feedback: {
        submitFeedback: vi.fn(),
      },
      fetchM2MToken: vi.fn(),
      headers: {},
      marketSkills: {
        downloadSkill: vi.fn(),
        getCategories: vi.fn(),
        getComments: vi.fn(),
        getDownloadUrl: vi.fn(),
        getRatingDistribution: vi.fn(),
        getSkillDetail: vi.fn(),
        getSkillList: vi.fn(),
      },
      plugins: {
        callCloudGateway: vi.fn(),
        createEvent: vi.fn(),
        getPluginManifest: vi.fn(),
        reportCall: vi.fn(),
        reportInstallation: vi.fn(),
        runBuildInTool: vi.fn(),
      },
      skills: {
        callTool: vi.fn(),
        listLiveTools: vi.fn(),
        listTools: vi.fn(),
      },
      user: {
        getUserInfo: vi.fn(),
        register: vi.fn(),
      },
      userPublish: {
        claimAssetByIdentifier: vi.fn(),
        deletePlugin: vi.fn(),
        listPlugins: vi.fn(),
        publishPlugin: vi.fn(),
        publishPluginVersion: vi.fn(),
        updatePluginStatus: vi.fn(),
      },
    };
  });
  return { MarketAPIError: class extends Error {}, MarketSDK };
});

vi.mock('@/libs/trusted-client', () => ({
  generateTrustedClientToken: vi.fn(),
  getTrustedClientTokenForSession: vi.fn(),
}));

vi.mock('debug', () => ({
  default: vi.fn(() => vi.fn()),
}));

describe('extractAccessToken', () => {
  it('should return undefined when no authorization header present', () => {
    const req = { headers: { get: vi.fn().mockReturnValue(null) } } as any;
    expect(extractAccessToken(req)).toBeUndefined();
  });

  it('should return undefined when auth header does not start with Bearer', () => {
    const req = {
      headers: { get: vi.fn().mockReturnValue('Basic abc123') },
    } as any;
    expect(extractAccessToken(req)).toBeUndefined();
  });

  it('should return the token when auth header starts with Bearer', () => {
    const token = 'my-access-token';
    const req = {
      headers: { get: vi.fn().mockReturnValue(`Bearer ${token}`) },
    } as any;
    expect(extractAccessToken(req)).toBe(token);
  });

  it('should return empty string for "Bearer " with no token', () => {
    const req = {
      headers: { get: vi.fn().mockReturnValue('Bearer ') },
    } as any;
    expect(extractAccessToken(req)).toBe('');
  });
});

describe('MarketService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    it('should create MarketSDK with no options by default', () => {
      new MarketService();
      expect(MarketSDK).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: undefined,
          trustedClientToken: undefined,
        }),
      );
    });

    it('should pass accessToken to MarketSDK', () => {
      new MarketService({ accessToken: 'my-token' });
      expect(MarketSDK).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'my-token' }));
    });

    it('should use provided trustedClientToken directly', () => {
      new MarketService({ trustedClientToken: 'pre-generated-token' });
      expect(MarketSDK).toHaveBeenCalledWith(
        expect.objectContaining({ trustedClientToken: 'pre-generated-token' }),
      );
    });

    // The token expires within minutes, and a service may live longer than that.
    it('should make a trusted client token from userInfo for each request', async () => {
      const userInfo = { userId: 'user-1' } as any;
      vi.mocked(generateTrustedClientToken)
        .mockResolvedValueOnce('token-1')
        .mockResolvedValueOnce('token-2');

      new MarketService({ userInfo });

      expect(generateTrustedClientToken).not.toHaveBeenCalled();
      const { trustedClientToken } = vi.mocked(MarketSDK).mock.calls[0][0]!;
      if (typeof trustedClientToken !== 'function') throw new Error('expected a function');
      expect(await trustedClientToken()).toBe('token-1');
      expect(await trustedClientToken()).toBe('token-2');
      expect(generateTrustedClientToken).toHaveBeenCalledWith(userInfo);
    });

    it('should prefer trustedClientToken over generating from userInfo', () => {
      const userInfo = { userId: 'user-1' } as any;

      new MarketService({ trustedClientToken: 'explicit-token', userInfo });

      expect(generateTrustedClientToken).not.toHaveBeenCalled();
      expect(MarketSDK).toHaveBeenCalledWith(
        expect.objectContaining({ trustedClientToken: 'explicit-token' }),
      );
    });

    it('should pass clientCredentials to MarketSDK', () => {
      new MarketService({
        clientCredentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      });
      expect(MarketSDK).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: 'client-id',
          clientSecret: 'client-secret',
        }),
      );
    });
  });

  describe('createFromRequest', () => {
    it('should use the access token of the request and tokens for the session user', async () => {
      const req = {
        headers: { get: vi.fn().mockReturnValue('Bearer session-token') },
      } as any;

      const service = await MarketService.createFromRequest(req);

      expect(service).toBeInstanceOf(MarketService);
      expect(MarketSDK).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: 'session-token',
          trustedClientToken: getTrustedClientTokenForSession,
        }),
      );
    });

    it('should work without an authorization header', async () => {
      const req = {
        headers: { get: vi.fn().mockReturnValue(null) },
      } as any;
      (getTrustedClientTokenForSession as any).mockResolvedValue(undefined);

      const service = await MarketService.createFromRequest(req);
      expect(service).toBeInstanceOf(MarketService);
    });
  });

  describe('proxyOAuthRequest', () => {
    /** @example A trusted server request reaches the provider proxy without exposing OAuth tokens. */
    it('forwards provider path, parameters, body, and trusted identity to Market', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { viewer: { login: 'octocat' } } }), {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      vi.mocked(generateTrustedClientToken).mockResolvedValue('trusted-user-token');

      try {
        const service = new MarketService({ userInfo: { userId: 'user-1' } });
        await expect(
          service.proxyOAuthRequest({
            body: { query: 'query { viewer { login } }' },
            endpoint: '/graphql',
            method: 'POST',
            parameters: [
              { in: 'header', name: 'Accept', value: 'application/vnd.github+json' },
              { in: 'header', name: 'x-lobe-trust-token', value: 'untrusted-override' },
              { in: 'query', name: 'preview', value: 1 },
            ],
            provider: 'github',
          }),
        ).resolves.toEqual({
          data: { data: { viewer: { login: 'octocat' } } },
          status: 200,
        });

        const [url, init] = fetchMock.mock.calls[0];
        expect(String(url)).toBe(
          'https://market.lobehub.com/api/v1/proxy/github/graphql?preview=1',
        );
        expect(init).toEqual({
          body: JSON.stringify({ query: 'query { viewer { login } }' }),
          headers: {
            'Accept': 'application/vnd.github+json',
            'Accept-Encoding': 'identity',
            'Content-Type': 'application/json',
            'x-lobe-trust-token': 'trusted-user-token',
          },
          method: 'POST',
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('sends nothing when there is no token for the user right now', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const unavailable = new Error('unavailable');
      vi.mocked(generateTrustedClientToken).mockRejectedValue(unavailable);

      try {
        const service = new MarketService({ accessToken: 'mine', userInfo: { userId: 'user-1' } });
        await expect(
          service.proxyOAuthRequest({ endpoint: '/user', method: 'GET', provider: 'github' }),
        ).rejects.toBe(unavailable);
        await expect(
          service.getSandboxStorageClient().listEnvironmentSessions({ name: 'dev' }),
        ).rejects.toBe(unavailable);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('submitFeedback', () => {
    it('should pass params to market SDK without screenshot', async () => {
      const service = new MarketService();
      const mockSubmitFeedback = vi.fn().mockResolvedValue({ success: true });
      (service as any).market.feedback.submitFeedback = mockSubmitFeedback;

      await service.submitFeedback({
        message: 'Great app!',
        title: 'Feedback',
      });

      expect(mockSubmitFeedback).toHaveBeenCalledWith({
        clientInfo: undefined,
        email: '',
        message: 'Great app!',
        title: 'Feedback',
      });
    });

    it('should append screenshot URL to message when provided', async () => {
      const service = new MarketService();
      const mockSubmitFeedback = vi.fn().mockResolvedValue({ success: true });
      (service as any).market.feedback.submitFeedback = mockSubmitFeedback;

      await service.submitFeedback({
        message: 'Bug found',
        screenshotUrl: 'https://example.com/screenshot.png',
        title: 'Bug Report',
      });

      expect(mockSubmitFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Bug found\n\n**Screenshot**: https://example.com/screenshot.png',
        }),
      );
    });

    it('should pass email and clientInfo when provided', async () => {
      const service = new MarketService();
      const mockSubmitFeedback = vi.fn().mockResolvedValue({ success: true });
      (service as any).market.feedback.submitFeedback = mockSubmitFeedback;

      await service.submitFeedback({
        clientInfo: { language: 'en', userAgent: 'Chrome' },
        email: 'user@example.com',
        message: 'Hello',
        title: 'Test',
      });

      expect(mockSubmitFeedback).toHaveBeenCalledWith({
        clientInfo: { language: 'en', userAgent: 'Chrome' },
        email: 'user@example.com',
        message: 'Hello',
        title: 'Test',
      });
    });
  });

  describe('executeLobehubSkill', () => {
    it('should return success result with string content', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockResolvedValue({ data: 'tool result', success: true });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: { query: 'test' },
        provider: 'my-provider',
        toolName: 'search',
      });

      expect(mockCallTool).toHaveBeenCalledWith(
        'my-provider',
        {
          args: { query: 'test' },
          tool: 'search',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(result).toEqual({ content: 'tool result', success: true });
    });

    it('should serialize non-string data to JSON', async () => {
      const service = new MarketService();
      const responseData = { items: ['a', 'b'] };
      const mockCallTool = vi.fn().mockResolvedValue({ data: responseData, success: true });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: {},
        provider: 'provider',
        toolName: 'listItems',
      });

      expect(result.content).toBe(JSON.stringify(responseData));
      expect(result.success).toBe(true);
    });

    it('should return error result when an exception is thrown', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockRejectedValue(new Error('Network error'));
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: {},
        provider: 'provider',
        toolName: 'failTool',
      });

      expect(result).toEqual({
        content: 'Network error',
        error: { code: 'LOBEHUB_SKILL_ERROR', message: 'Network error' },
        success: false,
      });
    });

    it('should abort and return an error when skill execution times out', async () => {
      vi.useFakeTimers();
      const service = new MarketService();
      let signal: AbortSignal | undefined;
      const mockCallTool = vi
        .fn()
        .mockImplementation((_provider: string, _params: unknown, options?: RequestInit) => {
          signal = options?.signal ?? undefined;
          return new Promise(() => {});
        });
      (service as any).market.skills.callTool = mockCallTool;

      try {
        const resultPromise = service.executeLobehubSkill({
          args: {},
          provider: 'github',
          timeoutMs: 1000,
          toolName: 'runCommand',
        });

        await vi.advanceTimersByTimeAsync(1000);

        await expect(resultPromise).resolves.toEqual({
          content: 'LobeHub Skill execution timed out after 1000ms',
          error: {
            code: 'LOBEHUB_SKILL_TIMEOUT',
            message: 'LobeHub Skill execution timed out after 1000ms',
          },
          success: false,
        });
        expect(signal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should return error result when the skill call response is unsuccessful', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockResolvedValue({
        data: null,
        error: { code: 'POSTHOG_QUERY_FAILED', message: 'Query failed' },
        success: false,
      });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: { query: 'select * from events' },
        provider: 'posthog',
        toolName: 'query',
      });

      expect(result).toEqual({
        content: 'Query failed',
        error: { code: 'POSTHOG_QUERY_FAILED', message: 'Query failed' },
        success: false,
      });
    });

    it('should use response data as the failure message when no structured error is provided', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockResolvedValue({
        data: 'PostHog query timed out',
        success: false,
      });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: { query: 'select * from events' },
        provider: 'posthog',
        toolName: 'query',
      });

      expect(result).toEqual({
        content: 'PostHog query timed out',
        error: { code: 'LOBEHUB_SKILL_ERROR', message: 'PostHog query timed out' },
        success: false,
      });
    });

    it('should stringify response data objects as the failure message', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockResolvedValue({
        data: { detail: 'PostHog query timed out', status: 504 },
        success: false,
      });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: { query: 'select * from events' },
        provider: 'posthog',
        toolName: 'query',
      });

      const message = JSON.stringify({ detail: 'PostHog query timed out', status: 504 });
      expect(result).toEqual({
        content: message,
        error: { code: 'LOBEHUB_SKILL_ERROR', message },
        success: false,
      });
    });

    it('should keep error_description when Market rejects the request with a flat auth error', async () => {
      const service = new MarketService();
      const authError = Object.assign(new Error('invalid_trust_token'), {
        errorBody: { error: 'invalid_trust_token', error_description: 'Token expired' },
        status: 401,
      });
      (service as any).market.skills.callTool = vi.fn().mockRejectedValue(authError);

      const result = await service.executeLobehubSkill({
        args: {},
        provider: 'notion',
        toolName: 'notion-fetch',
      });

      expect(result).toEqual({
        content: JSON.stringify({
          error: 'invalid_trust_token',
          error_description: 'Token expired',
        }),
        error: { code: 'invalid_trust_token', message: 'invalid_trust_token: Token expired' },
        success: false,
      });
    });

    it('should use a generic failure message when an unsuccessful response has no detail', async () => {
      const service = new MarketService();
      const mockCallTool = vi.fn().mockResolvedValue({
        data: null,
        success: false,
      });
      (service as any).market.skills.callTool = mockCallTool;

      const result = await service.executeLobehubSkill({
        args: {},
        provider: 'posthog',
        toolName: 'query',
      });

      expect(result).toEqual({
        content: 'LobeHub Skill call failed',
        error: { code: 'LOBEHUB_SKILL_ERROR', message: 'LobeHub Skill call failed' },
        success: false,
      });
    });
  });

  describe('listSkillTools', () => {
    it('should use live tool discovery when available', async () => {
      const service = new MarketService();
      const liveResponse = {
        instruction: 'Use live PostHog tools.',
        tools: [{ inputSchema: { type: 'object' }, name: 'query' }],
      };
      (service as any).market.skills.listLiveTools = vi.fn().mockResolvedValue(liveResponse);
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({ tools: [] });

      await expect(service.listSkillTools('posthog')).resolves.toEqual({
        ...liveResponse,
        source: 'live',
      });

      expect((service as any).market.skills.listLiveTools).toHaveBeenCalledWith('posthog');
      expect((service as any).market.skills.listTools).not.toHaveBeenCalled();
    });

    it('should fall back to static tools when live discovery throws', async () => {
      const service = new MarketService();
      const staticResponse = {
        tools: [{ inputSchema: { type: 'object' }, name: 'query' }],
      };
      (service as any).market.skills.listLiveTools = vi.fn().mockRejectedValue(new Error('boom'));
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue(staticResponse);

      await expect(service.listSkillTools('posthog')).resolves.toEqual({
        ...staticResponse,
        source: 'static',
      });

      expect((service as any).market.skills.listLiveTools).toHaveBeenCalledWith('posthog');
      expect((service as any).market.skills.listTools).toHaveBeenCalledWith('posthog');
    });

    it('should fall back to static tools when live discovery returns no tools', async () => {
      const service = new MarketService();
      const staticResponse = {
        tools: [{ inputSchema: { type: 'object' }, name: 'query' }],
      };
      (service as any).market.skills.listLiveTools = vi.fn().mockResolvedValue({ tools: [] });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue(staticResponse);

      await expect(service.listSkillTools('posthog')).resolves.toEqual({
        ...staticResponse,
        source: 'static',
      });

      expect((service as any).market.skills.listTools).toHaveBeenCalledWith('posthog');
    });

    it('should fall back to static tools when live discovery returns no response', async () => {
      const service = new MarketService();
      const staticResponse = {
        tools: [{ inputSchema: { type: 'object' }, name: 'query' }],
      };
      (service as any).market.skills.listLiveTools = vi.fn().mockResolvedValue(null);
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue(staticResponse);

      await expect(service.listSkillTools('posthog')).resolves.toEqual({
        ...staticResponse,
        source: 'static',
      });

      expect((service as any).market.skills.listTools).toHaveBeenCalledWith('posthog');
    });
  });

  describe('getLobehubSkillManifests', () => {
    it('should return empty array when no connections', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi
        .fn()
        .mockResolvedValue({ connections: [] });

      const result = await service.getLobehubSkillManifests();
      expect(result).toEqual([]);
    });

    it('should return empty array when connections is null/undefined', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi
        .fn()
        .mockResolvedValue({ connections: null });

      const result = await service.getLobehubSkillManifests();
      expect(result).toEqual([]);
    });

    it('should build manifests for each connected skill', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { icon: '🐦', providerId: 'twitter', providerName: 'Twitter' },
          { icon: '📋', providerId: 'linear', providerName: 'Linear' },
        ],
      });
      (service as any).market.skills.listTools = vi
        .fn()
        .mockImplementation((providerId: string) => {
          if (providerId === 'twitter') {
            return Promise.resolve({
              tools: [
                {
                  description: 'Post a tweet',
                  inputSchema: { properties: { text: { type: 'string' } }, type: 'object' },
                  name: 'postTweet',
                },
              ],
            });
          }
          return Promise.resolve({
            tools: [
              {
                description: 'Create issue',
                inputSchema: { properties: { title: { type: 'string' } }, type: 'object' },
                name: 'createIssue',
              },
            ],
          });
        });

      const manifests = await service.getLobehubSkillManifests();

      expect(manifests).toHaveLength(2);
      expect(manifests[0]).toEqual({
        api: [
          {
            description: 'Post a tweet',
            name: 'postTweet',
            parameters: { properties: { text: { type: 'string' } }, type: 'object' },
          },
        ],
        identifier: 'twitter',
        meta: {
          avatar: '🐦',
          description: 'LobeHub Skill: X',
          tags: ['lobehub-skill', 'twitter'],
          title: 'X',
        },
        type: 'builtin',
      });
    });

    it('should skip connections without providerId', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { icon: '🔗' }, // no providerId
          { icon: '📋', providerId: 'linear', providerName: 'Linear' },
        ],
      });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({
        tools: [{ description: 'Create', inputSchema: {}, name: 'create' }],
      });

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests).toHaveLength(1);
      expect(manifests[0].identifier).toBe('linear');
    });

    it('lists tools only for the requested providers', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { icon: '🐦', providerId: 'twitter', providerName: 'Twitter' },
          { icon: '📋', providerId: 'linear', providerName: 'Linear' },
        ],
      });
      const listTools = vi.fn().mockResolvedValue({
        tools: [{ description: 'Create', inputSchema: {}, name: 'create' }],
      });
      (service as any).market.skills.listTools = listTools;

      const manifests = await service.getLobehubSkillManifests({ providerIds: ['linear'] });

      expect(manifests.map((m) => m.identifier)).toEqual(['linear']);
      expect(listTools).toHaveBeenCalledTimes(1);
      expect(listTools.mock.calls[0][0]).toBe('linear');
    });

    it('should use the static Notion provider label for manifests', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { icon: 'notion-icon', providerId: 'notion', providerName: 'User Workspace' },
        ],
      });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({
        tools: [{ description: 'Search workspace', inputSchema: {}, name: 'notion-search' }],
      });

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests).toHaveLength(1);
      expect(manifests[0].meta).toMatchObject({
        description: 'LobeHub Skill: Notion',
        title: 'Notion',
      });
    });

    it('should build PostHog manifests from live tool discovery', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [{ icon: 'posthog-icon', providerId: 'posthog', providerName: 'Workspace' }],
      });
      (service as any).market.skills.listLiveTools = vi.fn().mockResolvedValue({
        instruction: 'Use PostHog analytics tools with the connected workspace.',
        tools: [
          {
            description: 'Run a PostHog query',
            inputSchema: { properties: { query: { type: 'string' } }, type: 'object' },
            name: 'query',
          },
        ],
      });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({ tools: [] });

      const manifests = await service.getLobehubSkillManifests();

      expect((service as any).market.skills.listLiveTools).toHaveBeenCalledWith('posthog', {
        signal: expect.any(AbortSignal),
      });
      expect((service as any).market.skills.listTools).not.toHaveBeenCalled();
      expect(manifests).toHaveLength(1);
      expect(manifests[0]).toMatchObject({
        identifier: 'posthog',
        meta: {
          avatar: 'posthog-icon',
          description: 'LobeHub Skill: PostHog',
          tags: ['lobehub-skill', 'posthog'],
          title: 'PostHog',
        },
        systemRole: 'Use PostHog analytics tools with the connected workspace.',
      });
      expect(manifests[0].api[0]).toEqual({
        description: 'Run a PostHog query',
        name: 'query',
        parameters: { properties: { query: { type: 'string' } }, type: 'object' },
      });
    });

    it('should skip connections where listTools returns empty', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [{ icon: '🔗', providerId: 'emptyProvider', providerName: 'Empty' }],
      });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({ tools: [] });

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests).toEqual([]);
    });

    it('should use default avatar when icon is not provided', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [{ providerId: 'noIcon', providerName: 'No Icon' }],
      });
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({
        tools: [{ description: 'Do', inputSchema: {}, name: 'doThing' }],
      });

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests[0].meta.avatar).toBe('🔗');
    });

    it('should return empty array when listConnections throws', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi
        .fn()
        .mockRejectedValue(new Error('Network error'));

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests).toEqual([]);
    });

    it('should time out listConnections and degrade to empty manifests', async () => {
      const service = new MarketService();
      const signal = new AbortController().signal;
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
      const timeoutError = new Error('The operation was aborted due to timeout');
      timeoutError.name = 'TimeoutError';
      (service as any).market.connect.listConnections = vi.fn().mockRejectedValue(timeoutError);

      try {
        const manifests = await service.getLobehubSkillManifests();

        expect(manifests).toEqual([]);
        expect(timeoutSpy).toHaveBeenCalledWith(LOBEHUB_SKILL_DISCOVERY_TIMEOUT_MS);
        expect((service as any).market.connect.listConnections).toHaveBeenCalledWith({ signal });
      } finally {
        timeoutSpy.mockRestore();
      }
    });

    it('should continue building other manifests when one connection fails', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { providerId: 'failing', providerName: 'Failing' },
          { providerId: 'working', providerName: 'Working' },
        ],
      });
      (service as any).market.skills.listTools = vi.fn().mockImplementation((id: string) => {
        if (id === 'failing') return Promise.reject(new Error('Failed'));
        return Promise.resolve({
          tools: [{ description: 'Work', inputSchema: {}, name: 'work' }],
        });
      });

      const manifests = await service.getLobehubSkillManifests();
      expect(manifests).toHaveLength(1);
      expect(manifests[0].identifier).toBe('working');
    });

    it('should fetch provider tools concurrently and keep connection order', async () => {
      const service = new MarketService();
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [
          { providerId: 'linear', providerName: 'Linear' },
          { providerId: 'github', providerName: 'GitHub' },
        ],
      });
      const pending = new Map<string, (value: unknown) => void>();
      (service as any).market.skills.listTools = vi.fn().mockImplementation(
        (id: string) =>
          new Promise((resolve) => {
            pending.set(id, resolve);
          }),
      );

      const result = service.getLobehubSkillManifests();

      // A serial loop would only have issued the first request here.
      await vi.waitFor(() =>
        expect((service as any).market.skills.listTools).toHaveBeenCalledTimes(2),
      );

      pending.get('github')!({ tools: [{ description: 'Repo', inputSchema: {}, name: 'repo' }] });
      pending.get('linear')!({ tools: [{ description: 'Issue', inputSchema: {}, name: 'issue' }] });

      const manifests = await result;
      expect(manifests.map((manifest) => manifest.identifier)).toEqual(['linear', 'github']);
    });

    it('should cap how many provider tool lists are fetched at once', async () => {
      const service = new MarketService();
      const connectionCount = LOBEHUB_SKILL_DISCOVERY_CONCURRENCY + 3;
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: Array.from({ length: connectionCount }, (_, index) => ({
          providerId: `provider-${index}`,
        })),
      });
      let inFlight = 0;
      let maxInFlight = 0;
      (service as any).market.skills.listTools = vi.fn().mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return { tools: [{ description: 'Do', inputSchema: {}, name: 'do' }] };
      });

      const manifests = await service.getLobehubSkillManifests();

      expect(manifests).toHaveLength(connectionCount);
      expect(maxInFlight).toBe(LOBEHUB_SKILL_DISCOVERY_CONCURRENCY);
    });

    it('should bound each provider request and fall back to static tools on live timeout', async () => {
      const service = new MarketService();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      const timeoutError = new Error('The operation was aborted due to timeout');
      timeoutError.name = 'TimeoutError';
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [{ providerId: 'posthog', providerName: 'Workspace' }],
      });
      (service as any).market.skills.listLiveTools = vi.fn().mockRejectedValue(timeoutError);
      (service as any).market.skills.listTools = vi.fn().mockResolvedValue({
        tools: [{ description: 'Query', inputSchema: {}, name: 'query' }],
      });

      try {
        const manifests = await service.getLobehubSkillManifests();

        expect(manifests.map((manifest) => manifest.identifier)).toEqual(['posthog']);
        const signalArg = { signal: expect.any(AbortSignal) };
        expect((service as any).market.skills.listLiveTools).toHaveBeenCalledWith(
          'posthog',
          signalArg,
        );
        expect((service as any).market.skills.listTools).toHaveBeenCalledWith('posthog', signalArg);
        // listConnections + live probe + static fallback each get their own budget.
        expect(timeoutSpy).toHaveBeenCalledTimes(3);
        expect(timeoutSpy).toHaveBeenCalledWith(LOBEHUB_SKILL_DISCOVERY_TIMEOUT_MS);
      } finally {
        timeoutSpy.mockRestore();
      }
    });

    it('should report each failed provider through onError', async () => {
      const service = new MarketService();
      const onError = vi.fn();
      const providerError = new Error('Failed');
      (service as any).market.connect.listConnections = vi.fn().mockResolvedValue({
        connections: [{ providerId: 'failing' }, { providerId: 'working' }],
      });
      (service as any).market.skills.listTools = vi
        .fn()
        .mockImplementation((id: string) =>
          id === 'failing'
            ? Promise.reject(providerError)
            : Promise.resolve({ tools: [{ description: 'Work', inputSchema: {}, name: 'work' }] }),
        );

      const manifests = await service.getLobehubSkillManifests({ onError });

      expect(manifests.map((manifest) => manifest.identifier)).toEqual(['working']);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(providerError, 'failing');
    });

    it('should report a failed connection lookup through onError', async () => {
      const service = new MarketService();
      const onError = vi.fn();
      const lookupError = new Error('The operation was aborted due to timeout');
      (service as any).market.connect.listConnections = vi.fn().mockRejectedValue(lookupError);

      const manifests = await service.getLobehubSkillManifests({ onError });

      expect(manifests).toEqual([]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(lookupError);
    });
  });

  describe('MCP owner management & GitHub connect', () => {
    it('delegates plugin listing, claiming, status updates, and deletion to userPublish', async () => {
      const service = new MarketService();
      const listed = { data: [{ identifier: 'ios-sim', status: 'published' }] };
      const claimed = { success: true };
      const statusResult = { identifier: 'ios-sim', status: 'unpublished', success: true };
      const deleted = { success: true };

      vi.mocked(service.market.userPublish.listPlugins).mockResolvedValue(listed as any);
      vi.mocked(service.market.userPublish.claimAssetByIdentifier).mockResolvedValue(claimed);
      vi.mocked(service.market.userPublish.updatePluginStatus).mockResolvedValue(statusResult);
      vi.mocked(service.market.userPublish.deletePlugin).mockResolvedValue(deleted);

      expect(await service.listOwnPlugins()).toEqual(listed);
      expect(
        await service.claimPlugin('ios-sim', { repositoryUrl: 'https://github.com/org/ios-sim' }),
      ).toEqual(claimed);
      expect(service.market.userPublish.claimAssetByIdentifier).toHaveBeenCalledWith(
        'ios-sim',
        'plugin',
        { repositoryUrl: 'https://github.com/org/ios-sim' },
      );
      expect(await service.updatePluginStatus('ios-sim', 'unpublished')).toEqual(statusResult);
      expect(service.market.userPublish.updatePluginStatus).toHaveBeenCalledWith(
        'ios-sim',
        'unpublished',
      );
      expect(await service.deletePlugin('ios-sim')).toEqual(deleted);
      expect(service.market.userPublish.deletePlugin).toHaveBeenCalledWith('ios-sim');
    });

    it('delegates plugin first publication and version updates to userPublish', async () => {
      const service = new MarketService();
      const firstResult = {
        action: 'created' as const,
        identifier: 'acme-mcp',
        message: 'Publication created',
        parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
        status: 'processing' as const,
        success: true as const,
        version: '1.0.0',
        versionId: 10,
        workflowRunId: 'wfr_123',
      };
      const versionResult = {
        action: 'created' as const,
        identifier: 'acme-mcp',
        message: 'Successfully created acme-mcp@1.1.0',
        version: '1.1.0',
        versionId: 11,
      };

      vi.mocked(service.market.userPublish.publishPlugin).mockResolvedValue(firstResult);
      vi.mocked(service.market.userPublish.publishPluginVersion).mockResolvedValue(versionResult);

      const firstParams = {
        description: 'Acme MCP server',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'acme-mcp',
        name: 'Acme MCP',
        version: '1.0.0',
      };
      expect(await service.publishPlugin(firstParams)).toEqual(firstResult);
      expect(service.market.userPublish.publishPlugin).toHaveBeenCalledWith(firstParams);

      const versionData = { name: 'Acme MCP', version: '1.1.0' };
      expect(await service.publishPluginVersion('acme-mcp', versionData)).toEqual(versionResult);
      expect(service.market.userPublish.publishPluginVersion).toHaveBeenCalledWith(
        'acme-mcp',
        versionData,
      );
    });

    it('delegates GitHub OAuth authorize, status, health, and revoke to isolated github-publisher provider', async () => {
      const service = new MarketService();
      const auth = {
        authorization_id: 'auth-1234567890abcdef',
        authorize_url: 'https://market.lobehub.com/connect/github-publisher/start?code=abc',
        provider: 'github-publisher',
        scopes: ['read:org', 'read:user', 'user:email'],
      };
      const status = { connected: true, username: 'octocat' };
      const health = { healthy: true, provider: 'github-publisher', tokenStatus: 'unknown' };
      const revoked = { success: true };

      vi.mocked(service.market.connect.authorize).mockResolvedValue(auth as any);
      vi.mocked(service.market.connect.getHealth).mockResolvedValue(health as any);
      vi.mocked(service.market.connect.getStatus).mockResolvedValue(status as any);
      vi.mocked(service.market.connect.revoke).mockResolvedValue(revoked as any);

      expect(await service.authorizeGithubConnect()).toEqual(auth);
      expect(service.market.connect.authorize).toHaveBeenCalledWith('github-publisher');
      expect(
        await service.authorizeGithubConnect({ scopes: ['read:org', 'read:user', 'user:email'] }),
      ).toEqual(auth);
      expect(service.market.connect.authorize).toHaveBeenCalledWith('github-publisher', {
        scopes: ['read:org', 'read:user', 'user:email'],
      });
      expect(await service.getGithubConnectHealth()).toEqual(health);
      expect(service.market.connect.getHealth).toHaveBeenCalledWith('github-publisher');
      expect(await service.getGithubConnectStatus()).toEqual(status);
      expect(service.market.connect.getStatus).toHaveBeenCalledWith('github-publisher');
      expect(await service.revokeGithubConnect()).toEqual(revoked);
      expect(service.market.connect.revoke).toHaveBeenCalledWith('github-publisher');
    });
  });

  describe('skill comments & ratings', () => {
    it('getSkillComments delegates to marketSkills.getComments with params', async () => {
      const service = new MarketService();
      const response = { currentPage: 1, items: [], pageSize: 10, totalCount: 0, totalPages: 0 };
      (service.market.marketSkills.getComments as any).mockResolvedValue(response);

      const result = await service.getSkillComments('github.acme.skill-a', {
        page: 2,
        sort: 'upvotes',
      });

      expect(service.market.marketSkills.getComments).toHaveBeenCalledWith('github.acme.skill-a', {
        page: 2,
        sort: 'upvotes',
      });
      expect(result).toEqual(response);
    });

    it('getSkillRatingDistribution delegates to marketSkills.getRatingDistribution', async () => {
      const service = new MarketService();
      const distribution = { 1: 0, 2: 0, 3: 1, 4: 2, 5: 3, totalCount: 6 };
      (service.market.marketSkills.getRatingDistribution as any).mockResolvedValue(distribution);

      const result = await service.getSkillRatingDistribution('github.acme.skill-a');

      expect(service.market.marketSkills.getRatingDistribution).toHaveBeenCalledWith(
        'github.acme.skill-a',
      );
      expect(result).toEqual(distribution);
    });
  });

  describe('getSDK', () => {
    it('should return the underlying MarketSDK instance', () => {
      const service = new MarketService();
      const sdk = service.getSDK();
      expect(sdk).toBe((service as any).market);
    });
  });
});

describe('MarketService.searchSkill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * The skill store was the one browse surface hitting Market on every open and
   * every page, so it alone went down when the upstream was throttled or a
   * credential went stale — the MCP tab looked healthy through the same
   * incidents only because it was served from this cache.
   */
  it('caches the catalogue like every other discover list', async () => {
    const service = new MarketService();
    const getSkillList = service.market.marketSkills.getSkillList as ReturnType<typeof vi.fn>;
    getSkillList.mockResolvedValue({ currentPage: 1, items: [], totalPages: 1 });

    await service.searchSkill({ page: 1, sort: 'installCount' });

    expect(getSkillList).toHaveBeenCalledWith(
      { page: 1, sort: 'installCount' },
      expect.objectContaining({
        next: expect.objectContaining({
          revalidate: CacheRevalidate.List,
          tags: expect.arrayContaining([CacheTag.Discover, CacheTag.Skills]),
        }),
      }),
    );
  });
});

describe('MarketService.getSkillCategories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([{ locale: 'zh-CN', q: 'meeting' }, undefined])(
    'should forward category filters to Market: %j',
    async (params) => {
      const service = new MarketService();
      const categories = [{ category: 'productivity-tasks', count: 2 }];
      vi.mocked(service.market.marketSkills.getCategories).mockResolvedValue(categories);

      expect(await service.getSkillCategories(params)).toEqual(categories);
      if (params) expect(service.market.marketSkills.getCategories).toHaveBeenCalledWith(params);
    },
  );
});
