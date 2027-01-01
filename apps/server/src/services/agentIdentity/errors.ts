/**
 * Why an account write was refused, in terms a caller can show to a person.
 *
 * Conflicts — the request was valid, the deployment's state refuses it:
 * - `identifier_taken`: another live account already routes on this handle, so
 *   mounting it again would make inbound delivery ambiguous.
 *
 * Limits — the request was valid, an allowance is used up:
 * - `account_limit_reached`: the person already owns as many accounts as the
 *   provider allows one person.
 * - `send_limit_reached`: the person, the account or the deployment has sent as
 *   much as the provider allows for now.
 *
 * Invalid requests — no state would make them succeed:
 * - `capabilities_required`: a mounted account's provider is not registered,
 *   so only the caller can state what the account can do.
 * - `provider_managed`: the provider is registered, so its accounts are opened
 *   through `provision`, never mounted from caller-supplied handles.
 * - `provider_owned_field`: the patch names a field the provider owns.
 * - `invalid_settings`: the patch's settings are not a shape this build accepts.
 * - `reply_target_not_owned`: the message named as a reply target lives in
 *   another account's inbox, so answering it would send as that account.
 */
export type AgentAccountErrorCode =
  | 'account_limit_reached'
  | 'capabilities_required'
  | 'identifier_taken'
  | 'invalid_settings'
  | 'provider_managed'
  | 'provider_owned_field'
  | 'reply_target_not_owned'
  | 'send_limit_reached';

const INVALID_REQUEST_CODES = new Set<AgentAccountErrorCode>([
  'capabilities_required',
  'invalid_settings',
  'provider_managed',
  'provider_owned_field',
  'reply_target_not_owned',
]);

const LIMIT_CODES = new Set<AgentAccountErrorCode>(['account_limit_reached', 'send_limit_reached']);

const reasonOf = (code: AgentAccountErrorCode): AgentAccountError['reason'] => {
  if (INVALID_REQUEST_CODES.has(code)) return 'invalid';
  return LIMIT_CODES.has(code) ? 'limit' : 'conflict';
};

/** A refusal the transport layer maps to a 409, a 429 or a 400, never to a 500. */
export class AgentAccountError extends Error {
  readonly code: AgentAccountErrorCode;
  /** How a transport should answer: state conflict (409), used-up limit (429), bad request (400). */
  readonly reason: 'conflict' | 'invalid' | 'limit';

  constructor(code: AgentAccountErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'AgentAccountError';
    this.reason = reasonOf(code);
  }
}

export const isAgentAccountError = (error: unknown): error is AgentAccountError =>
  error instanceof AgentAccountError;
