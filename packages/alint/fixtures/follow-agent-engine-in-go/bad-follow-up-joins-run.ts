// @ts-nocheck — alint calibration fixture, not production code.
import { drainFollowUps, returnFollowUps } from './queue';

const MAX_JOINED_FOLLOW_UPS = 5;

/** Right before the next model call of a running turn. */
export const joinFollowUps = async (scope, state, messages) => {
  const drained = await drainFollowUps(scope);

  // alint-expect
  const joining = drained.filter((entry) => entry.mode === 'steer' && !state.forceFinish);
  await returnFollowUps(
    scope,
    drained.filter((entry) => !joining.includes(entry)),
  );

  for (const entry of joining.slice(0, MAX_JOINED_FOLLOW_UPS)) {
    await messages.create({ content: entry.prompt, role: 'user', topicId: scope.topicId });
  }
};
