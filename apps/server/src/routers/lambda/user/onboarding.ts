import { UserOnboardingSchema } from '@lobechat/types';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';

import { userProcedure } from './procedures';

export const onboardingRouter = router({
  getOrCreateOnboardingState: userProcedure.query(async ({ ctx }) => {
    return ctx.createOnboardingService().getOrCreateState();
  }),
  finishOnboarding: userProcedure.input(z.object({})).mutation(async ({ ctx }) => {
    return ctx.createOnboardingService().finishOnboarding();
  }),
  updateOnboarding: userProcedure.input(UserOnboardingSchema).mutation(async ({ ctx, input }) => {
    return ctx.createOnboardingService().updateOnboarding(input);
  }),
});
