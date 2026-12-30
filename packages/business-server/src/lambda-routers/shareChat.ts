import { router } from '@/libs/trpc/lambda';

/**
 * The visitor-facing chat API of a shared Agent (runs, topics, uploads, interventions). Empty in
 * the open-source build, which has no Agent sharing; a deployment with sharing overrides this
 * module.
 */
export const shareChatRouter = router({});
