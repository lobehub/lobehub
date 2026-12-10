import { describe, expect, it } from 'vitest';

import { CredsManifest } from './manifest';
import { CredsApiName } from './types';

const policyOf = (name: string) =>
  CredsManifest.api.find((item) => item.name === name)?.humanIntervention;

describe('CredsManifest approval policy', () => {
  it('lets device credential authorization follow the approval mode', () => {
    // `always` parks auto-approve runs on a card and blocks the owner's
    // scheduled tasks outright, since no mode can skip it.
    expect(policyOf(CredsApiName.authorizeDeviceCredential)).toBe('required');
  });

  it('keeps the secret entry form mandatory: only the user can type the value', () => {
    expect(policyOf(CredsApiName.requestCredsInput)).toBe('always');
  });
});

describe('CredsManifest secure form link', () => {
  const linkApi = CredsManifest.api.find(
    (item) => item.name === CredsApiName.requestCredsInputLink,
  );
  const formApi = CredsManifest.api.find((item) => item.name === CredsApiName.requestCredsInput);

  it('runs without a person, since it only hands out a link', () => {
    // A static `always` API is refused, and not offered, in headless runs:
    // the very runs this link exists for.
    expect(linkApi?.humanIntervention).toBeUndefined();
  });

  it('is offered only to runs nobody can answer in-app', () => {
    expect(linkApi?.unattendedOnly).toBe(true);
    expect(formApi?.unattendedOnly).toBeUndefined();
  });

  it('asks for the same fields as the in-app form', () => {
    expect(linkApi?.parameters).toBe(formApi?.parameters);
  });
});
