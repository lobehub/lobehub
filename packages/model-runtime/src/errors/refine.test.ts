import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';
import { ToolCallIdTooLongError } from '@lobechat/utils/toolCallIdIssue';
import { describe, expect, it } from 'vitest';

import { refineErrorCode } from './refine';

describe('refineErrorCode', () => {
  it('does not touch a specific (non-refinable) errorType', () => {
    expect(
      refineErrorCode({
        errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
        message: '429 status code (no body)',
      }),
    ).toBeUndefined();
  });

  describe('un-typed throw wrappers', () => {
    // A raw `Error` (e.g. a Drizzle "Failed query: …" throw) is wrapped by
    // formatErrorForState as InternalServerError (HTTP 500). It must still reach
    // the message patterns, otherwise it persists as a bare, un-classified 500.
    it('reclassifies a 500-wrapped Drizzle throw into DatabasePersistError', () => {
      expect(
        refineErrorCode({
          errorType: String(ChatErrorType.InternalServerError),
          message: 'Failed query: rollback\nparams: ',
        }),
      ).toBe(AgentRuntimeErrorType.DatabasePersistError);
    });

    // A browser run and the `lh` CLI only hold the message of the refused request.
    it.each([
      String(ChatErrorType.InternalServerError),
      AgentRuntimeErrorType.AgentRuntimeError,
      AgentRuntimeErrorType.HeteroAgentRuntimeError,
    ])('finds a thought signature in the tool call id from the text of a %s', (errorType) => {
      const message = (id: string) => new ToolCallIdTooLongError(id).message;
      expect(refineErrorCode({ errorType, message: message('call_1__thought__QUJD') })).toBe(
        AgentRuntimeErrorType.ToolCallIdEmbedsThoughtSignature,
      );
      expect(refineErrorCode({ errorType, message: message('x'.repeat(4000)) })).toBeUndefined();
    });

    it('refines a CLI Agent failure, but never back into the generic bucket', () => {
      const errorType = AgentRuntimeErrorType.HeteroAgentRuntimeError;
      expect(refineErrorCode({ errorType, message: 'Failed query: select 1' })).toBe(
        AgentRuntimeErrorType.DatabasePersistError,
      );
      expect(refineErrorCode({ errorType, message: 'x.map is not a function' })).toBeUndefined();
    });

    it('reclassifies an AgentRuntimeError-wrapped throw via its message', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.AgentRuntimeError,
          message: 'Failed query: select "id" from "messages"',
        }),
      ).toBe(AgentRuntimeErrorType.DatabasePersistError);
    });

    it('reclassifies a 500-wrapped V8 JSON.parse throw into HarnessJsonParseError', () => {
      // The production shape: a `SyntaxError` out of some harness `JSON.parse`,
      // wrapped as a bare 500 and therefore invisible to every dashboard.
      expect(
        refineErrorCode({
          errorType: String(ChatErrorType.InternalServerError),
          message: 'Bad escaped character in JSON at position 46269 (line 1 column 46270)',
        }),
      ).toBe(AgentRuntimeErrorType.HarnessJsonParseError);
    });

    it.each([
      'Unterminated string in JSON at position 12 (line 1 column 13)',
      "Expected ',' or '}' after property value in JSON at position 23",
      'Unexpected end of JSON input',
    ])('covers the other V8 JSON.parse phrasings: %s', (message) => {
      expect(
        refineErrorCode({ errorType: String(ChatErrorType.InternalServerError), message }),
      ).toBe(AgentRuntimeErrorType.HarnessJsonParseError);
    });

    it('does not claim a JSON-parse phrase coming from a typed provider error', () => {
      // Only the catch-all wrappers are refinable, so an upstream body that
      // merely quotes a parse failure keeps its own provider code.
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderServiceUnavailable,
          message: 'upstream said: Unexpected end of JSON input',
        }),
      ).toBeUndefined();
    });

    it('leaves a 500 wrapper unrefined when nothing matches', () => {
      expect(
        refineErrorCode({
          errorType: String(ChatErrorType.InternalServerError),
          message: 'some opaque internal failure with no registered pattern',
        }),
      ).toBeUndefined();
    });

    // The HTTP-status fallback is provider-only: a leading "429"/"500" in a
    // harness/DB/Redis throw is not a real upstream status and must NOT recast
    // the error with provider retry/failure semantics.
    it('does not apply the HTTP-status fallback to un-typed wrappers', () => {
      expect(
        refineErrorCode({
          errorType: String(ChatErrorType.InternalServerError),
          message: '429 some harness throw with no registered pattern',
        }),
      ).toBeUndefined();
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.AgentRuntimeError,
          httpStatus: 500,
          message: 'opaque internal failure',
        }),
      ).toBeUndefined();
    });
  });

  describe('message-pattern pass', () => {
    it('classifies media download failures as RemoteMediaDownloadFailed', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          httpStatus: 400,
          message: 'failed to download or process media content',
        }),
      ).toBe(AgentRuntimeErrorType.RemoteMediaDownloadFailed);
    });

    it('reclassifies a rate-limit message into RateLimitExceeded', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '429 status code (no body)',
        }),
      ).toBe(AgentRuntimeErrorType.RateLimitExceeded);
    });

    it('reclassifies a 503 service message into ProviderServiceUnavailable', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '503 Service temporarily unavailable',
        }),
      ).toBe(AgentRuntimeErrorType.ProviderServiceUnavailable);
    });

    it('reclassifies the SDK "Connection error." wrapper into ProviderNetworkError', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: 'Connection error.',
        }),
      ).toBe(AgentRuntimeErrorType.ProviderNetworkError);
    });

    it('routes a quota message carried by RateLimitExceeded to InsufficientQuota', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.RateLimitExceeded,
          message:
            '429 you (VBoarder2026) have reached your monthly usage limit, upgrade for higher limits',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
    });

    it('keeps a real rate-limit message on RateLimitExceeded', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.RateLimitExceeded,
          message: '429 Provider returned error',
        }),
      ).toBeUndefined();
    });

    it.each([AgentRuntimeErrorType.RateLimitExceeded, AgentRuntimeErrorType.QuotaLimitReached])(
      'keeps a platform-provider quota failure on %s',
      (errorType) => {
        const message = 'You exceeded your current quota, please check your plan.';
        expect(refineErrorCode({ errorType, message, provider: 'lobehub' })).toBeUndefined();
        expect(refineErrorCode({ errorType, message, provider: 'google' })).toBe(
          AgentRuntimeErrorType.InsufficientQuota,
        );
      },
    );

    it.each([
      '429 Tokens per minute: token limit reached, retry in 12s',
      '429 TPM token limit reached',
      'Maximum output token limit reached',
      'Context token limit reached',
    ])('does not read a short-window or length cap as a quota failure: %s', (message) => {
      expect(
        refineErrorCode({ errorType: AgentRuntimeErrorType.RateLimitExceeded, message }),
      ).toBeUndefined();
    });

    it.each([
      '429 {"error":{"message":"API key token quota exceeded (10004021/10000000 tokens in the last 0h)"}}',
      '429 API key monthly spending limit exceeded: 205,46 / 200,00',
      '429 Your credit balance is running low for account <org-1>, please recharge immediately',
    ])('routes an exhausted provider account to InsufficientQuota: %s', (message) => {
      expect(refineErrorCode({ errorType: AgentRuntimeErrorType.RateLimitExceeded, message })).toBe(
        AgentRuntimeErrorType.InsufficientQuota,
      );
    });

    it('routes an exhausted account token allowance to InsufficientQuota', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.RateLimitExceeded,
          message: '429 Daily token limit reached for your plan',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
    });

    it('keeps an upstream overload QuotaLimitReached message out of InsufficientQuota', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.QuotaLimitReached,
          message: '当前分组 default 上游模型 gemini-4-neon 负载已饱和，请稍后再试！',
        }),
      ).toBeUndefined();
    });

    it('routes Google prepayment billing errors to InsufficientQuota', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message:
            'Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: 'This API method requires billing to be enabled. Please enable billing.',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
    });

    it('routes a rolling weekly cap to InsufficientQuota (not the 429 rate-limit fallback)', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '429 Weekly usage limit reached. Resets in 2 days. To continue using this…',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
    });

    it('routes gateway HTML / openresty to UpstreamGatewayError', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '<center>openresty</center>',
        }),
      ).toBe(AgentRuntimeErrorType.UpstreamGatewayError);
    });

    it('routes a marshal failure to UpstreamMalformedResponse', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: 'failed to marshal request body to JSON',
        }),
      ).toBe(AgentRuntimeErrorType.UpstreamMalformedResponse);
    });

    it('routes a bare "400 status code" to UpstreamHttpError', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '400 status code (no body)',
        }),
      ).toBe(AgentRuntimeErrorType.UpstreamHttpError);
    });
  });

  describe('HTTP-status fallback (no message match)', () => {
    it('classifies a structured 413 as RequestBodyTooLarge', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          httpStatus: 413,
          message: 'opaque HTML response',
        }),
      ).toBe(AgentRuntimeErrorType.RequestBodyTooLarge);
    });

    it('uses the structured status when the message carries no pattern', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          httpStatus: 402,
          message: 'some opaque upstream text',
        }),
      ).toBe(AgentRuntimeErrorType.InsufficientQuota);
    });

    it('falls back to the leading status in the message when no structured status', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          message: '500 upstream blew up in a way we have never seen',
        }),
      ).toBe(AgentRuntimeErrorType.ProviderServiceUnavailable);
    });

    it('buckets other 4xx with no context into UpstreamHttpError', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.ProviderBizError,
          httpStatus: 409,
          message: 'conflict, no details',
        }),
      ).toBe(AgentRuntimeErrorType.UpstreamHttpError);
    });
  });

  describe('connection failures', () => {
    const { AgentRuntimeError, ProviderBizError, ProviderNetworkError, ProviderStreamInterrupted } =
      AgentRuntimeErrorType;
    const failures = [
      ['fetch failed', ProviderNetworkError],
      ['Connection error.', ProviderNetworkError],
      ['Request timed out.', ProviderNetworkError],
      ['connect ECONNREFUSED 203.0.113.7:443', ProviderNetworkError],
      ['read ECONNRESET', ProviderNetworkError],
      ['write EPIPE', ProviderNetworkError],
      ['getaddrinfo ENOTFOUND api.example.com', ProviderNetworkError],
      ['getaddrinfo EAI_AGAIN api.example.com', ProviderNetworkError],
      ['socket hang up', ProviderNetworkError],
      ['other side closed', ProviderNetworkError],
      [
        'Client network socket disconnected before secure TLS connection was established',
        ProviderNetworkError,
      ],
      ['The operation was aborted due to timeout', ProviderNetworkError],
      ['upstream error: do request failed: read ECONNRESET', ProviderNetworkError],
      ['terminated', ProviderStreamInterrupted],
      [
        'Invalid response body while trying to fetch https://api.example.com/v1: Premature close',
        ProviderStreamInterrupted,
      ],
    ] as const;

    it.each(failures)('names "%s" from a provider adapter', (message, code) => {
      expect(refineErrorCode({ errorType: AgentRuntimeError, message })).toBe(code);
      expect(refineErrorCode({ errorType: ProviderBizError, message })).toBe(code);
    });

    // Redis and Postgres say the same, and their raw throws arrive as a 500.
    it.each(['connect ECONNREFUSED 10.0.0.1:6379', 'read ECONNRESET', 'terminated'])(
      'does not blame the provider for a 500-wrapped "%s"',
      (message) => {
        const errorType = String(ChatErrorType.InternalServerError);
        expect(refineErrorCode({ errorType, message })).toBeUndefined();
      },
    );

    it.each([
      'x is not a function',
      'This operation was aborted',
      'The session was terminated by an administrator',
    ])('leaves "%s" with the engine', (message) => {
      expect(refineErrorCode({ errorType: AgentRuntimeError, message })).toBeUndefined();
    });

    it('prefers a cause the message names over the dropped connection', () => {
      expect(
        refineErrorCode({
          errorType: ProviderBizError,
          message: 'No available channel for model gpt-6-astra: read ECONNRESET',
        }),
      ).toBe(AgentRuntimeErrorType.NoAvailableChannel);
    });
  });

  it('keeps a genuine ProviderBizError residual unrefined', () => {
    expect(
      refineErrorCode({
        errorType: AgentRuntimeErrorType.ProviderBizError,
        message: 'Upstream request failed',
      }),
    ).toBeUndefined();
  });

  describe('re-refines the fallback buckets themselves', () => {
    // formatErrorForState is idempotent: an inner pass can demote a
    // ProviderBizError to UpstreamHttpError (4xx + no recognized message), then
    // an outer pass re-enriches. UpstreamHttpError must stay refinable so the
    // later pass can still upgrade it once the message is recognizable.
    it('upgrades an UpstreamHttpError once its message matches a pattern', () => {
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.UpstreamHttpError,
          message: 'Hệ thống đang bận, vui lòng thử lại sau ít phút.',
        }),
      ).toBe(AgentRuntimeErrorType.ProviderServiceUnavailable);
    });

    it('leaves an UpstreamHttpError untouched when nothing matches', () => {
      // No status fallback for UpstreamHttpError (status-refinable is
      // ProviderBizError only), so an unrecognized 4xx residual stays put.
      expect(
        refineErrorCode({
          errorType: AgentRuntimeErrorType.UpstreamHttpError,
          httpStatus: 409,
          message: 'conflict, no details',
        }),
      ).toBeUndefined();
    });

    it('upgrades a bare-500 (InternalServerError) once its message matches', () => {
      expect(
        refineErrorCode({
          errorType: String(ChatErrorType.InternalServerError),
          message: '参数错误超过100个',
        }),
      ).toBe(AgentRuntimeErrorType.InvalidRequestFormat);
    });
  });
});
