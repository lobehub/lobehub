import { diag, metrics } from '@opentelemetry/api';

export const LOGIN_TOKEN_METER_NAME = 'login-token';
export const LOGIN_TOKENS_METRIC = 'login_tokens_total';

export type LoginTokenKind = 'access' | 'cli_sandbox' | 'hetero_operation' | 'unknown';

/** Where the token was presented. `unknown` is a caller that does not say. */
export type LoginTokenSurface = 'connector_callback' | 'openapi' | 'trpc' | 'unknown' | 'webapi';

/** `pass`, or why a check of issuer, audience and purpose would refuse the token. */
export type LoginTokenVerdict =
  | 'audience_missing'
  | 'audience_unexpected'
  | 'issuer_missing'
  | 'issuer_unexpected'
  | 'pass'
  | 'purpose_unknown';

export interface LoginTokenMetric {
  kind: LoginTokenKind;
  surface: LoginTokenSurface;
  verdict: LoginTokenVerdict;
}

const createCounter = () =>
  metrics.getMeter(LOGIN_TOKEN_METER_NAME).createCounter(LOGIN_TOKENS_METRIC, {
    description:
      'JWTs accepted as a login, by kind, surface, and the verdict of a stricter claims check.',
    unit: '{token}',
  });

let counter: ReturnType<typeof createCounter> | undefined;

/** The counter is created lazily so an import before OTEL registration does not bind a no-op meter. */
export const recordLoginToken = ({ kind, surface, verdict }: LoginTokenMetric) => {
  try {
    (counter ??= createCounter()).add(1, { kind, surface, verdict });
  } catch (error) {
    diag.error('[observability-otel] login-token metric recording failed', error);
  }
};
