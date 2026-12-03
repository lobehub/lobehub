import { describe, expect, it } from 'vitest';

import { CredsManifest } from './manifest';
import { CredsApiName } from './types';

const policyOf = (name: string) =>
  CredsManifest.api.find((item) => item.name === name)?.humanIntervention;

describe('CredsManifest approval policy', () => {
  it('lets device credential authorization follow the approval mode', () => {
    // `always` parks auto-approve runs on a card and blocks unattended runs
    // (scheduled tasks) outright, since no mode can skip it.
    expect(policyOf(CredsApiName.authorizeDeviceCredential)).toBe('required');
  });

  it('keeps the secret entry form mandatory: only the user can type the value', () => {
    expect(policyOf(CredsApiName.requestCredsInput)).toBe('always');
  });
});
