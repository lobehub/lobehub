import { describe, expect, it } from 'vitest';

import { initialTopicMetadataSchema } from './index';

describe('initialTopicMetadataSchema', () => {
  it('carries every field a first send needs to be born with', () => {
    // These travel because the server cannot read the client's pre-topic state.
    // A key this schema does not know is stripped without a word and the call
    // still answers 200, so the loss is invisible from both ends — which is why
    // the assertion is on the parse rather than on any caller.
    const metadata = {
      heteroPermissionMode: 'plan' as const,
      heteroPlanMode: false,
      heteroRunAccount: {
        accountId: 'pur_coding_plan_1',
        deviceId: 'dev-mac-1',
      },
      repos: ['lobehub/lobehub'],
      sandboxInstanceId: 'a2c1d0e4-0000-4000-8000-000000000000',
      sandboxWorkingDirectory: 'reports',
      workingDirectory: 'projects/atlas',
    };

    expect(initialTopicMetadataSchema.parse(metadata)).toEqual(metadata);
  });

  it('accepts an empty patch — a conversation may start with none of this', () => {
    expect(initialTopicMetadataSchema.parse({})).toEqual({});
  });
});
