import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The desktop app's `cli` OTA root when this process is the CLI the app embeds, else
 * undefined. The app's entry sets both variables; requiring Electron as well keeps an npm
 * `lh` started from an embedded CLI's child process (which inherits the env) out of it.
 */
export const desktopCliOtaRoot = (): string | undefined => {
  if (process.env.LOBEHUB_CLI_EMBEDDED !== '1' || !process.versions.electron) return;
  return process.env.LOBEHUB_CLI_OTA_ROOT || undefined;
};

export interface DesktopCliCheck {
  /** The version new `lh` calls run after the check. */
  active?: string;
  at: number;
  error?: string;
  /** `updated`, `up-to-date`, `failed`, or why the release was skipped. */
  outcome: string;
  remoteVersion?: string;
}

export const readDesktopCliCheck = (otaRoot: string): DesktopCliCheck | undefined => {
  try {
    const check = JSON.parse(readFileSync(path.join(otaRoot, 'last-check.json'), 'utf8'));
    return typeof check?.at === 'number' && typeof check.outcome === 'string' ? check : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Ask the running desktop app to check for a CLI update now and wait for its answer.
 * Resolves undefined when the app does not answer in time (it is not running).
 */
export const requestDesktopCliCheck = async (
  otaRoot: string,
  { pollMs = 500, timeoutMs = 90_000 } = {},
): Promise<DesktopCliCheck | undefined> => {
  const requestedAt = Date.now();
  mkdirSync(otaRoot, { recursive: true });
  writeFileSync(path.join(otaRoot, 'check-request'), String(requestedAt));
  const deadline = requestedAt + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const check = readDesktopCliCheck(otaRoot);
    if (check && check.at >= requestedAt) return check;
  }
  return undefined;
};
