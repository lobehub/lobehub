import { describe, expect, it } from 'vitest';

import { SYSTEM_TOPIC_TRIGGERS } from '../recent';

/**
 * Acceptance verifier runs open one isolated topic per check item and stamp it
 * `trigger: 'verify'`. Recent is a user-facing feed, so those rows must be
 * excluded there exactly as they are in the chat sidebar
 * (`MAIN_SIDEBAR_EXCLUDE_TRIGGERS` in `src/const/topic.ts`).
 */
describe('SYSTEM_TOPIC_TRIGGERS', () => {
  it('keeps acceptance verifier topics out of Recent', () => {
    expect(SYSTEM_TOPIC_TRIGGERS).toContain('verify');
  });
});
