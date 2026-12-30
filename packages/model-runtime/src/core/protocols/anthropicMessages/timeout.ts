/**
 * Keep Anthropic SDK's timeout explicit so non-streaming structured output
 * calls with large max_tokens do not hit the SDK's long-request guard before
 * the request is sent. The default stays below Vercel Hobby's 300s function
 * duration limit while provider/router options can still override it.
 */
export const DEFAULT_ANTHROPIC_TIMEOUT = 295_000;
