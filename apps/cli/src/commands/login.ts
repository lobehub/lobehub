import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { resolveOidcBaseUrl } from '@lobechat/utils/oidcBaseUrl';
import type { Command } from 'commander';

import { cliFetch } from '../api/fetch';
import { getUserIdFromApiKey } from '../auth/apiKey';
import { saveCredentials } from '../auth/credentials';
import { parseJwtSub } from '../auth/resolveToken';
import { readCliApiKeyEnv } from '../constants/auth';
import { CLI_PRODUCT_NAME } from '../constants/identity';
import { OFFICIAL_SERVER_URL } from '../constants/urls';
import { registerDevice, resolveDeviceIdentity } from '../device/register';
import { loadSettings, normalizeServerUrl, saveSettings, settingsForLogin } from '../settings';
import { log } from '../utils/logger';

const CLIENT_ID = 'lobehub-cli';
// How long `--pair` keeps retrying the token exchange through network errors. The code is
// already approved, so the first answer the server gives settles it either way.
const PAIR_REDEEM_TIMEOUT_SECONDS = 30;
const SCOPES = 'openid profile email offline_access';

interface LoginOptions {
  pair?: string;
  server: string;
}

interface DeviceAuthResponse {
  device_code: string;
  expires_in: number;
  interval: number;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
}

interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  token_type: string;
}

interface TokenErrorResponse {
  error: string;
  error_description?: string;
}

async function parseJsonResponse<T>(res: Response, endpoint: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    const contentType = res.headers.get('content-type') || 'unknown';
    throw new Error(
      `Expected JSON from ${endpoint}, got non-JSON response (status=${res.status}, content-type=${contentType}).`,
    );
  }
}

export function registerLoginCommand(program: Command) {
  program
    .command('login')
    .description(
      `Log in to ${CLI_PRODUCT_NAME} via browser (Device Code Flow) or configure API key server`,
    )
    .option('--server <url>', `${CLI_PRODUCT_NAME} server URL`, OFFICIAL_SERVER_URL)
    .option(
      '--pair <code>',
      `Log in without a browser using a one-time pairing code generated in ${CLI_PRODUCT_NAME}`,
    )
    .action(async (options: LoginOptions) => {
      const serverUrl = normalizeServerUrl(options.server) || OFFICIAL_SERVER_URL;

      log.info('Starting login...');

      const apiKey = readCliApiKeyEnv();
      if (apiKey) {
        try {
          await getUserIdFromApiKey(apiKey, serverUrl);

          // Device gateway addresses stay bound to the server they were saved for.
          saveSettings(settingsForLogin(loadSettings(), serverUrl));
          log.info('Login successful! Credentials saved.');
          return;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log.error(`API key validation failed: ${message}`);
          process.exit(1);
          return;
        }
      }

      const oidcUrl = await resolveOidcBaseUrl(serverUrl, cliFetch);

      // A pairing code is a device code the user already approved in the web app, so it skips
      // straight to the token exchange below — no browser, no user code.
      const pairCode = options.pair?.trim();
      let deviceAuth: DeviceAuthResponse;
      if (pairCode) {
        deviceAuth = {
          device_code: pairCode,
          expires_in: PAIR_REDEEM_TIMEOUT_SECONDS,
          interval: 0,
          user_code: '',
          verification_uri: '',
        };
      } else {
        // Step 1: Request device code
        try {
          const res = await cliFetch(`${oidcUrl}/device/auth`, {
            body: new URLSearchParams({
              client_id: CLIENT_ID,
              resource: 'urn:lobehub:chat',
              scope: SCOPES,
            }),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            method: 'POST',
          });

          if (!res.ok) {
            const text = await res.text();
            log.error(`Failed to start device authorization: ${res.status} ${text}`);
            process.exit(1);
            return;
          }

          deviceAuth = await parseJsonResponse<DeviceAuthResponse>(res, `${oidcUrl}/device/auth`);
        } catch (error: any) {
          log.error(`Failed to reach server: ${error.message}`);
          log.error(`Make sure ${oidcUrl} is reachable.`);
          process.exit(1);
          return;
        }

        // Step 2: Show user code and open browser
        const verifyUrl = deviceAuth.verification_uri_complete || deviceAuth.verification_uri;

        log.info('');
        log.info('  Open this URL in your browser:');
        log.info(`  ${verifyUrl}`);
        log.info('');
        log.info(`  Enter code: ${deviceAuth.user_code}`);
        log.info('');

        // Try to open browser automatically
        const opened = await openBrowser(verifyUrl);
        if (!opened) {
          log.warn('Could not open browser automatically.');
        }

        log.info('Waiting for authorization...');
      }

      // Step 3: Poll for token
      // A pairing code is redeemed at once; the 1s interval only paces retries on network errors.
      const interval = pairCode ? 1000 : (deviceAuth.interval || 5) * 1000;
      const expiresAt = Date.now() + deviceAuth.expires_in * 1000;

      let pollInterval = interval;

      while (Date.now() < expiresAt) {
        await sleep(pollInterval);

        try {
          const res = await cliFetch(`${oidcUrl}/token`, {
            body: new URLSearchParams({
              client_id: CLIENT_ID,
              device_code: deviceAuth.device_code,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            }),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            method: 'POST',
          });

          const body = await parseJsonResponse<TokenResponse & TokenErrorResponse>(
            res,
            `${oidcUrl}/token`,
          );

          // Check body for error field — some proxies may return 200 for error responses
          if (pairCode && body.error === 'invalid_grant') {
            log.error(
              'Pairing code is invalid or already used. Generate a new one and run login again.',
            );
            process.exit(1);
            return;
          }

          if (body.error) {
            switch (body.error) {
              case 'authorization_pending': {
                // Keep polling
                break;
              }
              case 'slow_down': {
                pollInterval += 5000;
                break;
              }
              case 'access_denied': {
                log.error('Authorization denied by user.');
                process.exit(1);
                return;
              }
              case 'expired_token': {
                log.error(
                  pairCode
                    ? 'Pairing code expired. Generate a new one and run login again.'
                    : 'Device code expired. Please run login again.',
                );
                process.exit(1);
                return;
              }
              default: {
                log.error(`Authorization error: ${body.error} - ${body.error_description || ''}`);
                process.exit(1);
                return;
              }
            }
          } else if (body.access_token) {
            saveCredentials({
              accessToken: body.access_token,
              expiresAt: body.expires_in
                ? Math.floor(Date.now() / 1000) + body.expires_in
                : undefined,
              refreshToken: body.refresh_token,
            });

            // Device gateway addresses stay bound to the server they were saved for.
            saveSettings(settingsForLogin(loadSettings(), serverUrl));

            // Register this device in the server registry right after auth, so
            // the device row exists without waiting for a later `lh connect`
            // (which only adds the channel-online step). Mirrors the desktop
            // app, which registers on login. Best-effort: a failure here must
            // not fail the login.
            //
            // Skip the `fallback` source: `lh login` has no `--device-id` and
            // persists no fallback id, so a machine without a readable
            // machine-id would derive a *fresh random* id on every login —
            // registering it just spawns orphan device rows that never match
            // the id a later `lh connect` resolves. Defer registration to
            // `connect` in that case, where the same id is reused for the WS.
            const identity = resolveDeviceIdentity(parseJwtSub(body.access_token));
            if (identity && identity.identitySource !== 'fallback') {
              try {
                await registerDevice(
                  { serverUrl, token: body.access_token, tokenType: 'jwt' },
                  identity,
                );
              } catch (err) {
                log.warn(`Device registration failed (non-fatal): ${(err as Error).message}`);
              }
            }

            log.info('Login successful! Credentials saved.');
            return;
          }
        } catch {
          // Network error — keep retrying
        }
      }

      log.error('Device code expired. Please run login again.');
      process.exit(1);
    });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveCommandExecutable(
  cmd: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!cmd) return undefined;

  // If command already contains a path, only check that exact location.
  if (cmd.includes('/') || cmd.includes('\\')) {
    return fs.existsSync(cmd) ? cmd : undefined;
  }

  const pathValue = process.env.PATH || '';
  if (!pathValue) return undefined;

  if (platform === 'win32') {
    const pathEntries = pathValue.split(';').filter(Boolean);
    const pathext = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
    const hasExtension = path.win32.extname(cmd).length > 0;
    const candidateNames = hasExtension ? [cmd] : [cmd, ...pathext.map((ext) => `${cmd}${ext}`)];

    // Prefer PATH lookup, then fall back to System32 for built-in tools like rundll32.
    const systemRoot = process.env.SystemRoot || process.env.WINDIR;
    if (systemRoot) {
      pathEntries.push(path.win32.join(systemRoot, 'System32'));
    }

    for (const entry of pathEntries) {
      for (const candidate of candidateNames) {
        const resolved = path.win32.join(entry, candidate);
        if (fs.existsSync(resolved)) return resolved;
      }
    }

    return undefined;
  }

  const pathEntries = pathValue.split(path.delimiter).filter(Boolean);
  for (const entry of pathEntries) {
    const resolved = path.join(entry, cmd);
    if (fs.existsSync(resolved)) return resolved;
  }

  return undefined;
}

export async function openBrowser(url: string): Promise<boolean> {
  const runCommand = (cmd: string, args: string[]) =>
    new Promise<boolean>((resolve) => {
      const executable = resolveCommandExecutable(cmd);
      if (!executable) {
        log.debug(`Could not open browser automatically: command not found in PATH: ${cmd}`);
        resolve(false);
        return;
      }

      try {
        execFile(executable, args, (err) => {
          if (err) {
            log.debug(`Could not open browser automatically: ${err.message}`);
            resolve(false);
            return;
          }
          resolve(true);
        });
      } catch (error: any) {
        log.debug(`Could not open browser automatically: ${error?.message || String(error)}`);
        resolve(false);
      }
    });

  if (process.platform === 'win32') {
    // On Windows, use rundll32 to invoke the default URL handler without a shell.
    return runCommand('rundll32', ['url.dll,FileProtocolHandler', url]);
  }

  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  return runCommand(cmd, [url]);
}
