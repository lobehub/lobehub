import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { appToHelperSchema, helperToAppSchema, parseHelperMessage } from '../protocol';

// Shared with apps/stream-mac (StreamHelperTests) and LobeHub Cloud's native/remote-control-win (helper_protocol_test):
// a change on one side fails the other. helper-protocol-win holds what only Windows sends,
// helper-protocol-mac what only the Mac helper speaks (its consent panel).
const fixtureRoot = path.join(__dirname, '../__fixtures__');
const fixtures = (dir: string, set = 'helper-protocol') => {
  const root = path.join(fixtureRoot, set);
  return readdirSync(path.join(root, dir)).map(
    (name) => [name, JSON.parse(readFileSync(path.join(root, dir, name), 'utf8'))] as const,
  );
};

describe('native helper protocol fixtures', () => {
  it.each(fixtures('app-to-helper'))('app → helper %s parses unchanged', (_name, value) => {
    expect(appToHelperSchema.parse(value)).toEqual(value);
  });

  it.each(fixtures('helper-to-app'))('helper → app %s parses unchanged', (_name, value) => {
    expect(parseHelperMessage(value)).toEqual(value);
  });

  it.each(fixtures('app-to-helper', 'helper-protocol-mac'))(
    'app → Mac helper %s parses unchanged',
    (_name, value) => {
      expect(appToHelperSchema.parse(value)).toEqual(value);
    },
  );

  it.each(fixtures('helper-to-app', 'helper-protocol-mac'))(
    'Mac helper → app %s parses unchanged',
    (_name, value) => {
      expect(parseHelperMessage(value)).toEqual(value);
    },
  );

  it.each(fixtures('app-to-helper', 'helper-protocol-win'))(
    'app → Windows publisher %s parses unchanged',
    (_name, value) => {
      expect(appToHelperSchema.parse(value)).toEqual(value);
    },
  );

  it.each(fixtures('helper-to-app', 'helper-protocol-win'))(
    'Windows publisher → app %s parses unchanged',
    (_name, value) => {
      expect(parseHelperMessage(value)).toEqual(value);
    },
  );

  it('takes only a 32-byte hex nonce and answer', () => {
    expect(appToHelperSchema.safeParse({ nonce: 'abc', type: 'challenge' }).success).toBe(false);
    expect(appToHelperSchema.safeParse({ nonce: 'A'.repeat(64), type: 'challenge' }).success).toBe(
      false,
    );
    expect(parseHelperMessage({ mac: '0'.repeat(63), type: 'challenge-response' })).toBeUndefined();
  });

  it('takes a sign request only as the fields of a stream session, never bytes to sign', () => {
    const request = {
      fields: {
        fingerprint: 'sha-256 AB:CD',
        peerDeviceId: 'air',
        role: 'publisher',
        sessionId: 's',
      },
      requestId: 1,
      type: 'sign-request',
    };
    expect(parseHelperMessage(request)).toEqual(request);
    expect(parseHelperMessage({ ...request, message: 'anything' })).toEqual(request);
    for (const fields of [
      { ...request.fields, fingerprint: 'lobehub/secret-channel/v1' },
      { ...request.fields, role: 'admin' },
      { ...request.fields, sessionId: 'a\nb' },
      { ...request.fields, peerDeviceId: '' },
    ]) {
      expect(parseHelperMessage({ ...request, fields })).toBeUndefined();
    }
  });

  it('ignores what the helper does not send', () => {
    expect(parseHelperMessage({ type: 'tool_call_request' })).toBeUndefined();
    expect(parseHelperMessage({ ready: 'yes', type: 'gateway-status' })).toBeUndefined();
    expect(helperToAppSchema.safeParse({ type: 'welcome' }).success).toBe(false);
  });
});
