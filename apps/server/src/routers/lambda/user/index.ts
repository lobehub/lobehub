import { mergeRouters } from '@/libs/trpc/lambda';

import { onboardingRouter } from './onboarding';
import { onboardingUnderstandingRouter } from './onboardingUnderstanding';
import { profileRouter } from './profile';
import { sessionRouter } from './session';
import { settingsRouter } from './settings';

export const userRouter = mergeRouters(
  profileRouter,
  onboardingUnderstandingRouter,
  settingsRouter,
  onboardingRouter,
  sessionRouter,
);

export type UserRouter = typeof userRouter;
