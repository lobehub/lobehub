import { describe, expect, it } from 'vitest';

import { LEGACY_WORK_TYPES, resolveAllowedWorkTypes } from '../registry';

describe('Work type registry opt-in for live_report', () => {
  it('excludes live_report from legacy and pre-live_report client requests', () => {
    expect(LEGACY_WORK_TYPES).not.toContain('live_report');
    expect(resolveAllowedWorkTypes()).not.toContain('live_report');
    expect(
      resolveAllowedWorkTypes({ includeArtboardWorks: true, includeFileWorks: true }),
    ).not.toContain('live_report');
  });

  it('includes live_report when includeLiveReportWorks is explicitly opted in', () => {
    expect(resolveAllowedWorkTypes({ includeLiveReportWorks: true })).toContain('live_report');
  });
});
