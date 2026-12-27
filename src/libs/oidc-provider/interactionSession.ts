import { errors } from 'oidc-provider';

/**
 * Whether reading an interaction failed because it can no longer be resumed: the browser has no
 * interaction cookie (a crawler or another device replaying the link), the interaction expired,
 * or its login session is gone or now belongs to another account. oidc-provider answers these
 * with its own 400 `invalid_request`; they are the caller's state, not a server fault.
 *
 * Match the class, not the text: the error's `message` is only `invalid_request` and the reason
 * sits in `error_description`.
 */
export const isInteractionSessionGone = (error: unknown): boolean =>
  error instanceof errors.SessionNotFound;
