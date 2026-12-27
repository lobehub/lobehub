import { router } from '@/libs/trpc/lambda';

/**
 * The creator-facing Agent Share API (publish, settings, stats). Agent sharing bills a visitor's
 * runs to the creator, so it ships only where that accounting exists: this open-source build has
 * none, and a deployment with sharing overrides this module.
 */
export const agentShareRouter = router({});
