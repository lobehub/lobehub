/**
 * Every What's New slug. Kept free of React and store imports so the e2e seed can
 * mark them all as seen: its returning test user would otherwise get the modal on
 * first load, and the modal's mask swallows every click the scenarios make.
 */
export const WHATS_NEW_SLUGS = ['compact-density-default'] as const;

export type WhatsNewSlug = (typeof WHATS_NEW_SLUGS)[number];
