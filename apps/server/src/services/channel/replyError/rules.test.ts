// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ChannelReplyErrorFacts } from '@/database/repositories/channel';

import { classifyReplyFailure, ruleBasedReplyError } from './rules';

const NOW = new Date('2026-11-20T00:00:00.000Z');

const facts = (
  operation: Partial<NonNullable<ChannelReplyErrorFacts['operation']>> | null,
  overrides: Partial<ChannelReplyErrorFacts> = {},
  job: Partial<ChannelReplyErrorFacts['job']> = {},
): ChannelReplyErrorFacts => ({
  agent: { id: 'agt', name: 'Coder' },
  deviceId: 'device-1',
  job: {
    acceptedAt: new Date(),
    blockedCode: null,
    id: 'job',
    messageId: 'msg',
    operationId: 'op',
    status: 'failed',
    threadId: null,
    topicId: 'tpc',
    ...job,
  },
  operation: operation && {
    error: null,
    interruption: null,
    model: 'claude-opus-4-7',
    provider: 'anthropic',
    startedAt: new Date(),
    status: 'error',
    topicId: 'tpc',
    userId: 'user',
    workspaceId: null,
    ...operation,
  },
  request: 'Why did the deploy fail?',
  requesterUserId: 'user',
  ...overrides,
});

describe('reply error cards for a requester who may not use the Agent', () => {
  // A visitor DMing a link-shared Claude Code Agent without its device grant got "the reply could
  // not start" and a Retry that could never succeed.
  it('asks the owner for access when a shared local CLI Agent refuses the visitor', () => {
    const refused = facts(
      {
        error: {
          message: 'This shared Agent cannot run for visitors in its current setup',
          type: 'ShareHeterogeneousAgentUnsupported',
        },
      },
      { share: { showErrorDetails: false } },
      { acceptedAt: null },
    );
    expect(classifyReplyFailure(refused)).toBe('access_required');
    expect(ruleBasedReplyError(refused, 'zh-CN', NOW)).toMatchObject({
      actions: ['request_access'],
      kind: 'access_required',
      summary: 'Coder 需要主人授权后才能使用。申请后，主人同意即可继续。',
    });
    expect(ruleBasedReplyError(refused, 'en-US', NOW).summary).toBe(
      "Coder needs its owner's permission before you can use it. Ask for access; it continues once they allow it.",
    );
  });

  it('says the owner declined, with asking again as the only step', () => {
    const declined = facts(
      null,
      {},
      { acceptedAt: null, blockedCode: 'access_denied', operationId: null, topicId: null },
    );
    expect(classifyReplyFailure(declined)).toBe('access_denied');
    expect(ruleBasedReplyError(declined, 'zh-CN', NOW)).toMatchObject({
      actions: ['request_access'],
      deviceId: null,
      errorMessage: null,
      errorType: null,
      kind: 'access_denied',
      summary: 'Coder 的主人拒绝了你的使用申请，这次没有回复。可以再次申请。',
    });
  });
});

describe('rule-based reply error cards', () => {
  it('explains an abandoned run and recommends resuming it', () => {
    const card = ruleBasedReplyError(
      facts({
        error: { message: 'Operation abandoned: inactivity_watchdog' },
        status: 'abandoned',
      }),
      'zh-CN',
      NOW,
    );
    expect(card).toEqual({
      actions: ['resume', 'retry'],
      deviceId: null,
      errorMessage: 'Operation abandoned: inactivity_watchdog',
      errorType: null,
      kind: 'watchdog',
      occurredAt: NOW.toISOString(),
      summary: 'Coder 长时间没有进展，这次回复被系统中止了。',
    });
  });

  it('points at the device when it could not be reached', () => {
    const card = ruleBasedReplyError(
      facts(
        {
          error: { message: 'The device is offline', type: 'DeviceGatewayNotConfigured' },
        },
        {},
        { acceptedAt: null },
      ),
      'en-US',
      NOW,
    );
    expect(card).toMatchObject({
      actions: ['retry', 'switch_device'],
      deviceId: 'device-1',
      errorType: 'DeviceGatewayNotConfigured',
      kind: 'device',
      summary: "Coder's device could not be reached, so the reply did not start.",
    });
  });

  it('tells a spent plan window from exhausted credits', () => {
    expect(
      ruleBasedReplyError(
        facts({ error: { message: "You've hit your weekly limit · resets Jul 3 at 1pm" } }),
        'en-US',
      ),
    ).toMatchObject({ actions: ['resume', 'switch_device'], kind: 'quota_usage' });
    expect(
      ruleBasedReplyError(
        facts({ error: { message: "You've reached your usage limit. Run /usage-credits" } }),
        'en-US',
      ),
    ).toMatchObject({ actions: ['switch_device', 'retry'], kind: 'quota_credit' });
  });

  it('recognises the device watchdog silence timeout', () => {
    expect(
      ruleBasedReplyError(
        facts({
          error: { message: 'No output for 20 minutes', type: 'HeteroAgentSilenceTimeout' },
        }),
        'zh-CN',
      ),
    ).toMatchObject({
      actions: ['resume', 'retry'],
      deviceId: 'device-1',
      kind: 'silence',
      summary: 'Coder 在设备上长时间没有任何输出，这次回复被中止了。',
    });
  });

  // A Claude Code run on a device whose proxy dropped the connection read as a vague "the reply was
  // cut off by a connection problem", with nothing saying the network or proxy was the cause.
  it('names the network and proxy when a device run lost its connection', () => {
    const dropped = facts({
      error: {
        message:
          'API Error: Connection dropped (ECONNRESET). Check the proxy set in https_proxy, then try again.',
        type: 'AgentRuntimeError',
      },
    });
    expect(classifyReplyFailure(dropped)).toBe('network');
    expect(ruleBasedReplyError(dropped, 'zh-CN', NOW)).toMatchObject({
      actions: ['resume', 'retry', 'switch_device'],
      deviceId: 'device-1',
      errorType: 'AgentRuntimeError',
      kind: 'network',
      summary:
        'Coder 所在设备的网络连接断开了，回复没能完成。请检查这台设备的网络和代理设置后重试。',
    });
    expect(ruleBasedReplyError(dropped, 'en-US', NOW).summary).toBe(
      "Coder's device lost its network connection, so the reply could not finish. Check that device's network and proxy settings, then try again.",
    );
  });

  it('recognises how runtimes word a lost connection', () => {
    for (const message of [
      'API Error: Connection error.',
      'socket hang up',
      'TypeError: fetch failed',
      'connect ECONNREFUSED 127.0.0.1:7890',
      'getaddrinfo ENOTFOUND api.anthropic.com',
      'stream disconnected before completion: error sending request',
    ])
      expect(classifyReplyFailure(facts({ error: { message } }))).toBe('network');
    // A 429 or a provider's own error is not the network.
    expect(classifyReplyFailure(facts({ error: { message: 'Rate limited (429)' } }))).toBe(
      'generic',
    );
  });

  it('leaves the proxy out of a cloud run, which the person cannot configure', () => {
    const card = ruleBasedReplyError(
      facts({ error: { message: 'read ECONNRESET' } }, { deviceId: null }),
      'zh-CN',
      NOW,
    );
    expect(card).toMatchObject({
      actions: ['resume', 'retry'],
      deviceId: null,
      kind: 'network',
      summary: 'Coder 的网络连接断开了，回复没能完成。可以稍后重试。',
    });
  });

  it('keeps a run that never started as could-not-start, even on a network error', () => {
    expect(
      classifyReplyFailure(facts({ error: { message: 'fetch failed' } }, {}, { acceptedAt: null })),
    ).toBe('dispatch');
  });

  it('only offers a fresh start for a run that never took its input', () => {
    expect(
      ruleBasedReplyError(
        facts(
          { error: { message: 'Agent could not start' }, status: 'error' },
          {},
          {
            acceptedAt: null,
          },
        ),
        'en-US',
      ),
    ).toMatchObject({ actions: ['retry'], kind: 'dispatch' });
  });

  it('falls back to a generic explanation, and to an empty reply when the run finished', () => {
    expect(
      classifyReplyFailure(facts({ error: { message: 'Cannot read properties of undefined' } })),
    ).toBe('generic');
    expect(classifyReplyFailure(facts({ status: 'done' }))).toBe('no_reply');
    expect(ruleBasedReplyError(facts({ status: 'done' }), 'en-US').summary).toBe(
      'Coder finished running without writing a reply.',
    );
  });

  // A provider's content filter refused the request: the card used to read as a vague "could not
  // reply" with a Retry that met the same filter again.
  it('names a content-policy refusal and offers no doomed retry or resume', () => {
    for (const type of [
      'ProviderContentModeration',
      'ProviderContentPolicyViolation',
      'ContentModeration',
      'ModelContentModerationCooldownUntil',
    ]) {
      expect(classifyReplyFailure(facts({ error: { message: 'blocked', type } }))).toBe(
        'content_moderation',
      );
    }
    const blocked = facts({ error: { message: 'blocked', type: 'ProviderContentModeration' } });
    expect(ruleBasedReplyError(blocked, 'zh-CN', NOW)).toMatchObject({
      actions: [],
      errorType: 'ProviderContentModeration',
      kind: 'content_moderation',
      summary:
        'Coder 的回复被模型的内容安全策略拦截了。调整请求内容后重新发送，或换一个 Agent 接力。',
    });
    expect(ruleBasedReplyError(blocked, 'en-US', NOW).summary).toBe(
      "Coder's reply was blocked by the model's content policy. Rephrase the request and send it again, or hand it to another Agent.",
    );
  });

  it("keeps a shared Agent's owner details and device out of the visitor's card", () => {
    const card = ruleBasedReplyError(
      facts(
        { error: { message: 'Owner key sk-123 was rejected', type: 'InvalidProviderAPIKey' } },
        { share: { showErrorDetails: false } },
      ),
      'en-US',
    );
    expect(card.errorMessage ?? '').not.toContain('sk-123');
    expect(card.actions).not.toContain('switch_device');
  });

  it("explains a shared Agent's monthly usage limit without offering a doomed retry", () => {
    const card = ruleBasedReplyError(
      facts(
        {
          error: {
            message: 'This shared Agent reached its monthly usage limit',
            type: 'ShareSpendLimitExceeded',
          },
        },
        { share: { showErrorDetails: false } },
        { acceptedAt: null },
      ),
      'zh-CN',
      NOW,
    );
    expect(card.kind).toBe('share_spend_limit');
    expect(card.actions).toEqual([]);
    expect(card.summary).toBe(
      'Coder 已用完这个分享的用量额度，这次没有回复。需要创建者提高额度才能继续。',
    );
    expect(card.errorType).toBe('ShareSpendLimitExceeded');
  });

  it("points a shared Agent's visitor to a tip once its visitor funds ran out", () => {
    const card = ruleBasedReplyError(
      facts(
        {
          error: {
            message: 'This shared Agent has run out of funds for visitor replies',
            type: 'ShareFundingExhausted',
          },
        },
        { share: { showErrorDetails: false } },
        { acceptedAt: null },
      ),
      'zh-CN',
      NOW,
    );
    expect(card.kind).toBe('share_funding');
    expect(card.actions).toEqual([]);
    expect(card.summary).toBe('Coder 的访客额度已用完，这次没有回复。打赏后即可继续使用。');
    expect(card.errorType).toBe('ShareFundingExhausted');
  });

  it("explains a shared Agent's message limit without offering a doomed resume", () => {
    const card = ruleBasedReplyError(
      facts(
        { error: { message: 'limit', type: 'ShareMessageLimitExceeded' } },
        { share: { showErrorDetails: false } },
      ),
      'en-US',
      NOW,
    );
    expect(card.kind).toBe('share_message_limit');
    expect(card.actions).toEqual([]);
    expect(card.summary).toBe(
      'Messages to Coder reached the limit its creator set, so it did not reply. Its creator needs to raise the limit.',
    );
  });

  // These read "Coder's reply could not start.", without saying what the visitor should change.
  it.each([
    ['SharePromptTooLong', 'share_prompt_too_long', '这条消息超出了 Coder 允许的长度'],
    ['ShareAttachmentTooLarge', 'share_attachment_too_large', '最多带 10 个文件，每个不超过 32 MB'],
    ['ShareFileStorageExceeded', 'share_file_storage', 'Coder 的附件空间已满'],
  ])('tells the visitor what to change when a share refuses %s', (type, kind, text) => {
    const card = ruleBasedReplyError(
      facts(
        { error: { message: 'refused', type } },
        { share: { showErrorDetails: false } },
        { acceptedAt: null },
      ),
      'zh-CN',
      NOW,
    );
    expect(card.kind).toBe(kind);
    expect(card.actions).toEqual([]);
    expect(card.summary).toContain(text);
  });

  it("never persists a shared Agent's owner detail, even with the share's details enabled", () => {
    const card = ruleBasedReplyError(
      facts(
        { error: { message: 'Owner key sk-123 was rejected', type: 'InvalidProviderAPIKey' } },
        { share: { showErrorDetails: true } },
      ),
      'en-US',
    );
    expect(card.errorMessage ?? '').not.toContain('sk-123');
    expect(card.actions).not.toContain('switch_device');
  });
});

describe('the classified error a client renders the card from', () => {
  it("files a model call's failure by the runtime's error table, with its provider and model", () => {
    const card = ruleBasedReplyError(
      facts({ error: { message: 'blocked', type: 'ContentModeration' } }),
      'en-US',
      NOW,
    );
    expect(card.kind).toBe('content_moderation');
    expect(card.error).toEqual({
      attribution: 'user',
      category: 'safety',
      code: 'ContentModeration',
      model: 'claude-opus-4-7',
      provider: 'anthropic',
      ref: 'E5001',
      retryable: false,
    });
  });

  it("takes a CLI Agent's own classification over its umbrella type's", () => {
    const card = ruleBasedReplyError(
      facts({
        error: {
          body: { details: { kind: 'usage_limit' } },
          category: 'quota',
          errorRef: 'H2001',
          message: "You've hit your session limit",
          type: 'AgentRuntimeError',
        },
      }),
      'en-US',
      NOW,
    );
    expect(card.error).toMatchObject({
      attribution: 'user',
      category: 'quota',
      code: 'AgentRuntimeError',
      ref: 'H2001',
      retryable: false,
    });
  });

  it("names no provider, model or owner's error type on a shared Agent's card", () => {
    const hidden = ruleBasedReplyError(
      facts(
        { error: { message: 'Owner key sk-123 was rejected', type: 'InvalidProviderAPIKey' } },
        { share: { showErrorDetails: false } },
      ),
      'en-US',
      NOW,
    );
    expect(hidden.error).toEqual({ code: hidden.errorType });
    expect(JSON.stringify(hidden)).not.toMatch(/InvalidProviderAPIKey|E1001|anthropic|claude/);

    const safe = ruleBasedReplyError(
      facts(
        { error: { message: 'Monthly usage limit reached', type: 'ShareSpendLimitExceeded' } },
        { share: { showErrorDetails: false } },
      ),
      'en-US',
      NOW,
    );
    expect(safe.error?.code).toBe('ShareSpendLimitExceeded');
    expect(safe.error).not.toHaveProperty('provider');
    expect(safe.error).not.toHaveProperty('model');
  });

  it('carries no classified error when the run recorded none', () => {
    const card = ruleBasedReplyError(facts(null, {}, { acceptedAt: null }), 'en-US', NOW);
    expect(card.kind).toBe('dispatch');
    expect(card).not.toHaveProperty('error');
  });

  it('explains missing cloud sandbox credentials and offers switching device without leaking to share visitors', () => {
    const op = {
      error: {
        body: {
          dispatch: {
            agentType: 'claude-code',
            missingCredential: 'CLAUDE_CODE_OAUTH_TOKEN',
            stage: 'sandbox_spawn',
          },
        },
        message: 'Hetero sandbox spawn failed',
        type: 'ServerAgentRuntimeError',
      },
    };
    const zh = ruleBasedReplyError(facts(op, { deviceId: null }), 'zh-CN', NOW);
    expect(zh.actions).toEqual(['switch_device', 'retry']);
    expect(zh.summary).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(zh.summary).toContain('绑定在线本地设备');

    const en = ruleBasedReplyError(facts(op, { deviceId: null }), 'en-US', NOW);
    expect(en.actions).toEqual(['switch_device', 'retry']);
    expect(en.summary).toContain('CLAUDE_CODE_OAUTH_TOKEN');

    const shared = ruleBasedReplyError(
      facts(op, { deviceId: null, share: { showErrorDetails: false } }),
      'zh-CN',
      NOW,
    );
    expect(shared.summary).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(shared.actions).not.toContain('switch_device');
  });

  it('explains unbound hetero agent dispatch failures and recommends binding a device', () => {
    const op = {
      error: {
        message: 'No bound device for hetero agent',
        type: 'ServerAgentRuntimeError',
      },
    };
    const zh = ruleBasedReplyError(
      facts(op, { deviceId: null }, { acceptedAt: null }),
      'zh-CN',
      NOW,
    );
    expect(zh.actions).toEqual(['switch_device', 'retry']);
    expect(zh.summary).toContain('还没有绑定可执行设备');

    const en = ruleBasedReplyError(
      facts(op, { deviceId: null }, { acceptedAt: null }),
      'en-US',
      NOW,
    );
    expect(en.actions).toEqual(['switch_device', 'retry']);
    expect(en.summary).toContain('no bound device');
  });
});
