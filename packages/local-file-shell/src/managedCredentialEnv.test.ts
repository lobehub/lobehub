import { expect, it } from 'vitest';

import { isManagedCredentialEnv } from './managedCredentialEnv';

it('accepts multiple database URLs in one credential', () => {
  const names = [
    'CLOUD_DATABASE_URL',
    'DATABASE_URL',
    'LOBEHUB_DATABASE_URL',
    'MARKET_DATABASE_URL',
  ];
  expect(isManagedCredentialEnv(Object.fromEntries(names.map((name) => [name, 'fixture'])))).toBe(
    true,
  );
});

it('enforces field, count and size limits without dropping unsafe keys', () => {
  const fields = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`A${i}_TOKEN`, 'fixture']));
  expect(isManagedCredentialEnv(fields(32))).toBe(true);
  expect(isManagedCredentialEnv({ EXAMPLE_TOKEN: 'x'.repeat(8192) })).toBe(true);
  for (const value of [
    null,
    [],
    {},
    'token',
    new Map(),
    fields(33),
    { EXAMPLE_TOKEN: '' },
    { EXAMPLE_TOKEN: 'x'.repeat(8193) },
    { EXAMPLE_TOKEN: 1 },
    { EXAMPLE_TOKEN: 'x\0y' },
    { LOBEHUB_CLI_API_KEY: 'x' },
    JSON.parse('{"EXAMPLE_TOKEN":"x","__proto__":"x"}'),
  ]) {
    expect(isManagedCredentialEnv(value)).toBe(false);
  }
});
