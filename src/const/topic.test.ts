import { MAIN_SIDEBAR_EXCLUDE_TRIGGERS, TopicTrigger } from './topic';

/**
 * Acceptance verifier runs open one isolated topic per check item
 * (`services/verify/agentVerifier.ts`) and stamp it with `trigger: 'verify'`.
 * That topic belongs to the acceptance report, not to the user's chat history,
 * so it must stay out of the sidebar list.
 */
describe('MAIN_SIDEBAR_EXCLUDE_TRIGGERS', () => {
  it('excludes acceptance verifier topics', () => {
    expect(TopicTrigger.Verify).toBe('verify');
    expect(MAIN_SIDEBAR_EXCLUDE_TRIGGERS).toContain(TopicTrigger.Verify);
  });

  it('still excludes every other system-owned trigger', () => {
    for (const trigger of [
      TopicTrigger.Channel,
      TopicTrigger.Cron,
      TopicTrigger.Document,
      TopicTrigger.Eval,
      TopicTrigger.GoalSupervision,
      TopicTrigger.RunTask,
      TopicTrigger.Webhook,
    ]) {
      expect(MAIN_SIDEBAR_EXCLUDE_TRIGGERS).toContain(trigger);
    }
  });
});
