import { describe, expect, it } from 'vitest';

import { describeRegistrationFailure, isOwnDeviceLimitError } from './register';

const limitError = Object.assign(
  new Error('You already have 1 of the 1 devices your plan allows.'),
  {
    data: { errorData: { code: 'OwnDeviceLimitReached' } },
  },
);

describe('describeRegistrationFailure', () => {
  it('points a full personal plan at the device page', () => {
    expect(isOwnDeviceLimitError(limitError)).toBe(true);
    expect(describeRegistrationFailure(limitError, 'https://app.example.com/')).toBe(
      'Device registration failed: You already have 1 of the 1 devices your plan allows.\n' +
        'Manage your devices or upgrade your plan at https://app.example.com/settings/devices?connect=1.',
    );
  });

  it("points a full workspace at the workspace's device settings", () => {
    expect(describeRegistrationFailure(limitError, 'https://app.example.com', 'ws_1')).toContain(
      "the workspace's device settings",
    );
  });

  it('keeps other failures to the server message', () => {
    expect(describeRegistrationFailure(new Error('conflict'), 'https://app.example.com')).toBe(
      'Device registration failed: conflict',
    );
  });
});
