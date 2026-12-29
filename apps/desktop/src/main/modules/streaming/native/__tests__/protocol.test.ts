import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { appToHelperSchema, helperToAppSchema, parseHelperMessage } from '../protocol';

// Shared with apps/stream-mac (StreamHelperTests): a change on one side fails the other.
const root = path.join(__dirname, '../__fixtures__/helper-protocol');
const fixtures = (dir: string) =>
  readdirSync(path.join(root, dir)).map(
    (name) => [name, JSON.parse(readFileSync(path.join(root, dir, name), 'utf8'))] as const,
  );

describe('native helper protocol fixtures', () => {
  it.each(fixtures('app-to-helper'))('app → helper %s parses unchanged', (_name, value) => {
    expect(appToHelperSchema.parse(value)).toEqual(value);
  });

  it.each(fixtures('helper-to-app'))('helper → app %s parses unchanged', (_name, value) => {
    expect(parseHelperMessage(value)).toEqual(value);
  });

  it('ignores what the helper does not send', () => {
    expect(parseHelperMessage({ type: 'tool_call_request' })).toBeUndefined();
    expect(parseHelperMessage({ ready: 'yes', type: 'gateway-status' })).toBeUndefined();
    expect(helperToAppSchema.safeParse({ type: 'welcome' }).success).toBe(false);
  });
});
