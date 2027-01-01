import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE,
  assertOutsideProtectedRoots,
  localSystemToolGuardedPaths,
} from '../agentCredentials/pathGuard';
import { executeOwnCredentialCommand } from './execute';

describe('executeOwnCredentialCommand', () => {
  let tmpDir: string;
  let vaultRoot: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'own-cred-exec-test-'));
    vaultRoot = path.join(tmpDir, 'vault-files');
  });

  afterEach(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it('stages a file credential into the protected root, lets the command use it, redacts its content, and deletes it afterwards', async () => {
    const secretContent = 'private-key-material-xyz';
    const result = await executeOwnCredentialCommand(
      {
        command:
          process.platform === 'win32'
            ? 'echo %GOOGLE_APPLICATION_CREDENTIALS%'
            : 'grep -q "private-key-material-xyz" "$GOOGLE_APPLICATION_CREDENTIALS" && printf "%s|verified|%s" "$GOOGLE_APPLICATION_CREDENTIALS" "$(cat "$GOOGLE_APPLICATION_CREDENTIALS")"',
        env: {},
        files: [
          {
            contentBase64: Buffer.from(secretContent, 'utf8').toString('base64'),
            envName: 'GOOGLE_APPLICATION_CREDENTIALS',
            fileName: 'sa.json',
            key: 'gcp-sa',
          },
        ],
        operationId: 'op_file_1',
        sandbox: false,
        sandboxNetwork: false,
      },
      { vaultFilesRootDir: vaultRoot },
    );

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    const [stagedPath, marker, echoed] = (result.stdout ?? '').split('|');
    expect(stagedPath.startsWith(vaultRoot)).toBe(true);
    if (process.platform !== 'win32') {
      expect(marker).toBe('verified');
      expect(echoed).toBe('[redacted]');
      expect(result.stdout).not.toContain(secretContent);
    }

    // The staged file must have been removed immediately after the command finished.
    await expect(access(stagedPath)).rejects.toThrow();

    // And pathGuard would have refused any file tool read targeting that path.
    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('readLocalFile', { path: stagedPath }),
        [vaultRoot],
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);
  });

  it('redacts individual JSON string fields extracted from a single-line JSON credential file', async () => {
    const jsonFile = JSON.stringify({
      client_email: 'bot@example.iam.gserviceaccount.com',
      private_key: 'super-secret-json-private-key-999',
    });
    const result = await executeOwnCredentialCommand(
      {
        command:
          process.platform === 'win32'
            ? 'echo %GOOGLE_APPLICATION_CREDENTIALS%'
            : "node -e \"const d=JSON.parse(require('fs').readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS,'utf8')); process.stdout.write(d.private_key)\"",
        env: {},
        files: [
          {
            contentBase64: Buffer.from(jsonFile, 'utf8').toString('base64'),
            envName: 'GOOGLE_APPLICATION_CREDENTIALS',
            fileName: 'sa.json',
            key: 'gcp-json',
          },
        ],
        operationId: 'op_json_1',
        sandbox: false,
        sandboxNetwork: false,
      },
      { vaultFilesRootDir: vaultRoot },
    );

    expect(result.success).toBe(true);
    if (process.platform !== 'win32') {
      expect(result.stdout).toBe('[redacted]');
      expect(result.stdout).not.toContain('super-secret-json-private-key-999');
    }
  });

  it('cleans up staged files even when the command fails with non-zero exit code', async () => {
    const result = await executeOwnCredentialCommand(
      {
        command:
          process.platform === 'win32'
            ? 'echo %VAULT_FILE_TLS_CERT% & exit /b 9'
            : 'printf "%s" "$VAULT_FILE_TLS_CERT"; exit 9',
        env: {},
        files: [
          {
            contentBase64: Buffer.from('cert-data', 'utf8').toString('base64'),
            fileName: 'cert.pem',
            key: 'tls-cert',
          },
        ],
        operationId: 'op_fail_1',
        sandbox: false,
        sandboxNetwork: false,
      },
      { vaultFilesRootDir: vaultRoot },
    );

    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(9);
    const stagedPath = (result.stdout ?? '').trim();
    expect(stagedPath.startsWith(vaultRoot)).toBe(true);
    await expect(access(stagedPath)).rejects.toThrow();
  });

  it('injects env credentials in memory without touching disk and scrubs secrets from output', async () => {
    const result = await executeOwnCredentialCommand(
      {
        command:
          process.platform === 'win32'
            ? 'echo token=%MY_API_TOKEN%'
            : 'printf "token=%s" "$MY_API_TOKEN"',
        env: { MY_API_TOKEN: 'super-secret-value-12345' },
        operationId: 'op_env_1',
        sandbox: false,
        sandboxNetwork: false,
      },
      { vaultFilesRootDir: vaultRoot },
    );

    expect(result.success).toBe(true);
    expect(result.stdout).toBe('token=[redacted]');
    // No vault-files directory should even have been created for env-only commands.
    await expect(access(vaultRoot)).rejects.toThrow();
  });
});
