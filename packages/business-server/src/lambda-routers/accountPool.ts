import { router } from '@/libs/trpc/lambda';

/**
 * Subscription account pools: shared sets of coding-agent accounts an agent can be bound to.
 * The open-source build has none; a deployment with pools overrides this module.
 */
export const accountPoolRouter = router({});
