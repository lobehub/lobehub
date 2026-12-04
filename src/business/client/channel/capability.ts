/**
 * Whether this build ships the collaboration channels client. It gates every channel entry
 * point (sidebar sections, routes, topic-manager sources) before the per-user feature flag.
 */
export const channelsAvailable: boolean = false;
