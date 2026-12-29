import { AgentRuntimeErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { refineErrorCode } from './refine';

const errorType = AgentRuntimeErrorType.ProviderBizError;

/** Wordings that also reach us from LobeHub's own provider. */
const thirdPartyCases: [string, string][] = [
  [
    '400 request (70211 tokens) exceeds the available context size (65536 tokens)',
    'ExceededContextWindow',
  ],
  ['400 Prompt exceeds max length', 'ExceededContextWindow'],
  ['400 Context window is full', 'ExceededContextWindow'],
  ['403 This model is not available in your subscription tier', 'InsufficientQuota'],
  ['403 Billing verification failed', 'InsufficientQuota'],
  ['403 An active OpenCode Go subscription is required', 'InsufficientQuota'],
  ['Request was rejected due to rate limiting', 'RateLimitExceeded'],
  [
    '404 The Stealth Example Alpha testing period has ended. It is now Example Flash.',
    'ModelNotFound',
  ],
  ['404 The model is not found', 'ModelNotFound'],
  ['400 unknown aliased model: example-1', 'ModelNotFound'],
  [
    '400 The current model cannot be routed at the moment, please try again later.',
    'NoAvailableChannel',
  ],
  ['404 0 endpoints out of 1 requested are available', 'NoAvailableChannel'],
  ['404 model route not found', 'NoAvailableChannel'],
  ['all eligible accounts are cooling down', 'ProviderServiceUnavailable'],
  ['Service temporarily overloaded', 'ProviderServiceUnavailable'],
  ['Service temporarily at capacity', 'ProviderServiceUnavailable'],
  ['400 The endpoint is paused', 'ProviderServiceUnavailable'],
  ['400 Download multimodal file timed out', 'RemoteMediaDownloadTimeout'],
  ['400 Error while downloading file', 'RemoteMediaDownloadFailed'],
  ['400 Failed to read image type=url', 'RemoteMediaDownloadFailed'],
  ['403 example-1 is only available on agentic harnesses', 'UnsupportedClient'],
  ["403 OpenCode's free tier can only be used from within OpenCode", 'UnsupportedClient'],
  ['Failed to refresh access token: 401', 'InvalidProviderAPIKey'],
  ['401 Authorization header is missing or empty', 'InvalidProviderAPIKey'],
  ['401 无效的令牌', 'InvalidProviderAPIKey'],
  [
    '400 Received multimodal data but multimodal processing is not enabled',
    'CapabilityNotSupported',
  ],
  ['400 请求模型不支持此内容', 'CapabilityNotSupported'],
  ["400 Invalid 'tools': array too long. Expected at most 128.", 'ExceededToolLimit'],
  ['400 At most 8 image(s) may be provided in one prompt', 'ExceededImageLimit'],
  ['{"code":413,"status":"Payload Too Large"}', 'RequestBodyTooLarge'],
  ['upstream answered status=413', 'RequestBodyTooLarge'],
  ['404 Invalid URL (POST /v1/chat/completions/chat/completions)', 'UserConfigError'],
  ['400 This model requires Global regions', 'UserConfigError'],
  ['Stream ended without receiving any events', 'ProviderStreamInterrupted'],
  ['Upstream idle timeout exceeded', 'ProviderStreamInterrupted'],
  ['upstream returned empty stream', 'ProviderStreamInterrupted'],
  ['您的网络可能存在异常波动，请稍后重试', 'ProviderNetworkError'],
  ['error code: 524', 'UpstreamGatewayError'],
  [
    '405 <html><head><title>405 Not Allowed</title></head><center>nginx</center></html>',
    'UpstreamGatewayError',
  ],
];

describe('provider wordings from the 2026 catch-all review', () => {
  it.each(thirdPartyCases)('classifies %j from a third-party provider as %s', (message, code) => {
    expect(refineErrorCode({ errorType, message, provider: 'example' })).toBe(code);
  });

  it.each(thirdPartyCases)('keeps %j from our own provider out of %s', (message, code) => {
    expect(refineErrorCode({ errorType, message, provider: 'lobehub' })).not.toBe(code);
    // The router may name the upstream it used instead of LobeHub.
    expect(
      refineErrorCode({ configuredProvider: 'lobehub', errorType, message, provider: 'example' }),
    ).not.toBe(code);
  });

  it.each([
    [
      'Prompt tokens (131000) leave less than 1024 tokens for completion within the model context window (131072) for model "example-1".',
      'ExceededContextWindow',
    ],
    [
      'Operation abandoned: partial snapshot recovered post-hoc',
      AgentRuntimeErrorType.OperationInactivityTimeout,
    ],
    ['400 检测到该会话包含敏感信息', 'ProviderContentPolicyViolation'],
    ['Gemini blocked the request: PROHIBITED_CONTENT', 'ProviderContentPolicyViolation'],
  ])('classifies %j whoever the provider is', (message, code) => {
    for (const provider of ['example', 'lobehub'])
      expect(refineErrorCode({ errorType, message, provider })).toBe(code);
  });

  it("does not read a CLI agent's missing working directory as a missing model", () => {
    const message = 'Working directory does not exist: /Users/user/project';
    expect(
      refineErrorCode({ errorType: AgentRuntimeErrorType.HeteroAgentRuntimeError, message }),
    ).toBeUndefined();
    expect(refineErrorCode({ errorType, message: '404 The model `x` does not exist' })).toBe(
      'ModelNotFound',
    );
  });
});
