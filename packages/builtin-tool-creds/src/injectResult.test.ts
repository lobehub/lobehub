import { describe, expect, it } from 'vitest';

import {
  buildInjectCredsFailure,
  buildInjectCredsOutcome,
  buildInjectCredsResult,
  CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE,
  INJECT_CREDENTIALS_FAILED_ERROR_TYPE,
  isCredentialEnvironmentPermissionError,
} from './injectResult';

describe('buildInjectCredsResult', () => {
  it('lists the variable names a single key injected, without values', () => {
    const result = buildInjectCredsResult(['deepseek'], {
      credentials: { env: { DEEPSEEK_API_KEY: 'sk******ab' } },
      notFound: [],
    });

    expect(result.content).toBe(
      [
        'Credentials injected successfully: deepseek.',
        'Injected per key (variable names only, values are never shown):',
        '- deepseek → DEEPSEEK_API_KEY',
      ].join('\n'),
    );
    expect(result.envVarsByKey).toEqual({ deepseek: ['DEEPSEEK_API_KEY'] });
    expect(result.content).not.toContain('sk******ab');
  });

  it('maps several keys using the server-resolved mapping', () => {
    const result = buildInjectCredsResult(['lobehub-database', 'deepseek'], {
      credentials: {
        env: {
          CLOUD_DATABASE_URL: 'po******db',
          DEEPSEEK_API_KEY: 'sk******ab',
          LOBEHUB_DATABASE_URL: 'po******db',
          MARKET_DATABASE_URL: 'po******db',
        },
      },
      envVarsByKey: {
        'deepseek': ['DEEPSEEK_API_KEY'],
        'lobehub-database': ['LOBEHUB_DATABASE_URL', 'CLOUD_DATABASE_URL', 'MARKET_DATABASE_URL'],
      },
    });

    expect(result.content).toContain(
      '- lobehub-database → LOBEHUB_DATABASE_URL, CLOUD_DATABASE_URL, MARKET_DATABASE_URL',
    );
    expect(result.content).toContain('- deepseek → DEEPSEEK_API_KEY');
    expect(result.unattributedEnvVars).toEqual([]);
    expect(result.content).not.toContain('******');
  });

  it('lists names it cannot attribute instead of guessing', () => {
    const result = buildInjectCredsResult(['a', 'b'], {
      credentials: { env: { A_1: 'x', B_1: 'y' } },
    });

    expect(result.envVarsByKey).toEqual({});
    expect(result.content).toContain('- (unattributed) → A_1, B_1');
  });

  it('includes file paths and keeps the not-found and unsupported notes', () => {
    const result = buildInjectCredsResult(['gcp', 'missing', 'header'], {
      credentials: {
        env: {},
        files: [{ filename: 'sa.json', key: 'gcp', path: '~/.creds/files/sa.json' }],
      },
      notFound: ['missing'],
      unsupportedInSandbox: ['header'],
    });

    expect(result.content).toBe(
      [
        'Credentials injected successfully: gcp.',
        'Injected per key (variable names only, values are never shown):',
        '- gcp → file ~/.creds/files/sa.json',
        'Not found: missing. Please configure them in Settings > Credentials. Not supported in sandbox: header.',
      ].join('\n'),
    );
    expect(result.injected).toEqual(['gcp']);
    expect(result.notFound).toEqual(['missing']);
  });

  it('passes the credentials on with every env value redacted', () => {
    const files = [{ filename: 'key.json', key: 'gcp', path: '~/.creds/files/key.json' }];
    const result = buildInjectCredsResult(['deepseek', 'gcp'], {
      credentials: { env: { DEEPSEEK_API_KEY: 'sk******ab' }, files },
      envVarsByKey: { deepseek: ['DEEPSEEK_API_KEY'] },
    });

    expect(result.credentials).toEqual({ env: { DEEPSEEK_API_KEY: '******' }, files });
    expect(JSON.stringify(result)).not.toContain('sk******ab');
  });

  describe('credential keys named like Object.prototype members', () => {
    it('does not read an inherited property for a file-only key', () => {
      const result = buildInjectCredsResult(['constructor'], {
        credentials: {
          env: {},
          files: [{ filename: 'sa.json', key: 'constructor', path: '~/.creds/files/sa.json' }],
        },
      });

      expect(result.content).toBe(
        [
          'Credentials injected successfully: constructor.',
          'Injected per key (variable names only, values are never shown):',
          '- constructor → file ~/.creds/files/sa.json',
        ].join('\n'),
      );
      expect(result.envVarsByKey).toEqual({});
    });

    it('ignores inherited entries of the server-resolved mapping', () => {
      const result = buildInjectCredsResult(['hasOwnProperty', 'deepseek'], {
        credentials: { env: { DEEPSEEK_API_KEY: 'sk******ab' } },
        envVarsByKey: { deepseek: ['DEEPSEEK_API_KEY'] },
      });

      expect(result.envVarsByKey).toEqual({ deepseek: ['DEEPSEEK_API_KEY'] });
      expect(result.content).toContain('- deepseek → DEEPSEEK_API_KEY');
      expect(result.content).not.toContain('hasOwnProperty →');
    });

    it('keeps a `__proto__` key as an own, serializable entry', () => {
      const result = buildInjectCredsResult(['__proto__'], {
        credentials: { env: { PROTO_TOKEN: 'ab******cd' } },
      });

      expect(Object.hasOwn(result.envVarsByKey, '__proto__')).toBe(true);
      expect(JSON.stringify(result.envVarsByKey)).toBe('{"__proto__":["PROTO_TOKEN"]}');
      expect(result.unattributedEnvVars).toEqual([]);
      expect(result.content).toContain('- __proto__ → PROTO_TOKEN');
    });
  });
});

describe('buildInjectCredsFailure and buildInjectCredsOutcome', () => {
  it('classifies credential environment permission errors without claiming keys are missing', () => {
    const errorMessage = 'Failed to prepare credential environment permissions';
    expect(isCredentialEnvironmentPermissionError(errorMessage)).toBe(true);

    const failure = buildInjectCredsFailure(new Error(errorMessage), ['DC_CLI_TOKEN']);

    expect(failure.success).toBe(false);
    expect(failure.error).toEqual({
      message: errorMessage,
      type: CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE,
    });
    expect(failure.state).toMatchObject({
      errorType: CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE,
      failedKeys: ['DC_CLI_TOKEN'],
      injected: [],
      notFound: [],
      success: false,
    });
    expect(failure.content).toContain(errorMessage);
    expect(failure.content).not.toMatch(/not found|missing/i);
    expect(failure.content).toContain('Do not read, search for, or reuse any local');
  });

  it('classifies file and directory permission errors as permission errors too', () => {
    expect(
      buildInjectCredsFailure(new Error('Failed to create sandbox credential directories'), ['A'])
        .error?.type,
    ).toBe(CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE);
    expect(
      buildInjectCredsFailure(new Error('Failed to prepare file credential permissions'), ['A'])
        .error?.type,
    ).toBe(CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE);
    expect(buildInjectCredsFailure(new Error('Sandbox network timeout'), ['A']).error?.type).toBe(
      INJECT_CREDENTIALS_FAILED_ERROR_TYPE,
    );
  });

  it('accepts a fresh retry after an initial permission error', () => {
    const first = buildInjectCredsFailure(
      new Error('Failed to prepare credential environment permissions'),
      ['DC_CLI_TOKEN'],
    );
    expect(first.success).toBe(false);

    const retry = buildInjectCredsOutcome(['DC_CLI_TOKEN', 'SHEAF_TOKEN'], {
      credentials: {
        env: { DC_CLI_TOKEN: 'dc******01', SHEAF_TOKEN: 'sh******02' },
      },
      envVarsByKey: {
        DC_CLI_TOKEN: ['DC_CLI_TOKEN'],
        SHEAF_TOKEN: ['SHEAF_TOKEN'],
      },
      notFound: [],
      success: true,
    });

    expect(retry.success).toBe(true);
    expect(retry.state.success).toBe(true);
    expect(retry.state.failedKeys).toEqual([]);
    expect(retry.state.injected).toEqual(['DC_CLI_TOKEN', 'SHEAF_TOKEN']);
  });

  it('treats notFound and unsupportedInSandbox as non-blocking outcomes while failing closed on real injection errors', () => {
    const keys = ['DC_CLI_TOKEN', 'SHEAF_TOKEN'];

    const nonThrowingFailure = buildInjectCredsOutcome(keys, {
      error: 'Failed to prepare credential environment permissions',
      success: false,
    });
    expect(nonThrowingFailure.success).toBe(false);
    expect(nonThrowingFailure.error?.type).toBe(CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE);
    expect(nonThrowingFailure.state.failedKeys).toEqual(keys);

    const partialNotFound = buildInjectCredsOutcome(keys, {
      credentials: { env: { SHEAF_TOKEN: 'sh******02' } },
      notFound: ['DC_CLI_TOKEN'],
      success: true,
    });
    expect(partialNotFound.success).toBe(true);
    expect(partialNotFound.error).toBeUndefined();
    expect(partialNotFound.state.success).toBe(false);
    expect(partialNotFound.state.injected).toEqual(['SHEAF_TOKEN']);
    expect(partialNotFound.state.notFound).toEqual(['DC_CLI_TOKEN']);
    expect(partialNotFound.state.failedKeys).toEqual([]);
    expect(partialNotFound.content).toContain('Not found: DC_CLI_TOKEN.');
    expect(partialNotFound.content).not.toContain('Do not read, search for, or reuse any local');

    const unsupported = buildInjectCredsOutcome(keys, {
      credentials: { env: { DC_CLI_TOKEN: 'dc******01' } },
      success: true,
      unsupportedInSandbox: ['SHEAF_TOKEN'],
    });
    expect(unsupported.success).toBe(true);
    expect(unsupported.error).toBeUndefined();
    expect(unsupported.state.success).toBe(false);
    expect(unsupported.state.injected).toEqual(['DC_CLI_TOKEN']);
    expect(unsupported.state.unsupportedInSandbox).toEqual(['SHEAF_TOKEN']);
    expect(unsupported.state.failedKeys).toEqual([]);

    const allNotFoundWithSuccessFalse = buildInjectCredsOutcome(['MISSING_KEY'], {
      notFound: ['MISSING_KEY'],
      success: false,
    });
    expect(allNotFoundWithSuccessFalse.success).toBe(true);
    expect(allNotFoundWithSuccessFalse.error).toBeUndefined();
    expect(allNotFoundWithSuccessFalse.state.failedKeys).toEqual([]);
    expect(allNotFoundWithSuccessFalse.state.notFound).toEqual(['MISSING_KEY']);

    const mixedFailureAndNotFound = buildInjectCredsOutcome(['DC_CLI_TOKEN', 'MISSING_KEY'], {
      error: 'Failed to prepare credential environment permissions',
      notFound: ['MISSING_KEY'],
      success: false,
    });
    expect(mixedFailureAndNotFound.success).toBe(false);
    expect(mixedFailureAndNotFound.error?.type).toBe(CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE);
    expect(mixedFailureAndNotFound.state.failedKeys).toEqual(['DC_CLI_TOKEN']);
    expect(mixedFailureAndNotFound.state.notFound).toEqual(['MISSING_KEY']);
    expect(mixedFailureAndNotFound.state.injected).toEqual([]);
    expect(mixedFailureAndNotFound.content).toContain('Not found: MISSING_KEY.');
  });
});
