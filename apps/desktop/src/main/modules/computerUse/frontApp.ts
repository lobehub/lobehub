import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 5000;
/** An app takes a moment to come forward: check for up to a second. */
const CHECK_ATTEMPTS = 20;
const CHECK_INTERVAL_MS = 50;

/**
 * NOTICE: `NSRunningApplication.activate` returns true from a background
 * process and changes nothing (macOS 27). Setting `AXFrontmost` works, with the
 * Accessibility permission Computer Use needs anyway.
 */
export const BRING_APP_FORWARD_SCRIPT = `
ObjC.import('ApplicationServices');
function bringAppForward(pid) {
  const app = $.AXUIElementCreateApplication(pid);
  return $.AXUIElementSetAttributeValue(app, $('AXFrontmost'), $.NSNumber.numberWithBool(true));
}
`;

export interface FrontApp {
  applicationId?: string;
  processId: number;
}

/**
 * The app in front. The list of windows cannot tell: an app
 * without an open window is in front too, and then no window has the focus.
 */
export const readFrontApp = async (): Promise<FrontApp | undefined> => {
  const options = { timeout: TIMEOUT_MS };
  const front = await execFileAsync('/usr/bin/lsappinfo', ['front'], options);
  const serial = front.stdout.trim();
  if (!serial) return undefined;
  const info = await execFileAsync(
    '/usr/bin/lsappinfo',
    ['info', '-only', 'bundleid,pid', serial],
    options,
  );
  const processId = /"pid"\s*=\s*(\d+)/.exec(info.stdout)?.[1];
  if (!processId) return undefined;
  return {
    applicationId: /"CFBundleIdentifier"\s*=\s*"([^"]+)"/.exec(info.stdout)?.[1],
    processId: Number(processId),
  };
};

const isInFront = async (processId: number) => (await readFrontApp())?.processId === processId;

/**
 * Makes sure an app is in front, and throws when it does not get there.
 *
 * NOTICE: AUV's `setFocus` picks the right window but can report success while
 * another app stays in front (AUV 0.0.43, seen with Chrome behind WeChat).
 * Taking its word for it would send what is typed next to the wrong app.
 */
export const ensureAppInFront = async (processId: number): Promise<void> => {
  if (await isInFront(processId)) return;
  const script = `${BRING_APP_FORWARD_SCRIPT}
function run(argv) {
  const code = bringAppForward(Number(argv[0]));
  if (code !== 0) throw new Error('AXFrontmost failed: ' + code);
}`;
  await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, String(processId)], {
    timeout: TIMEOUT_MS,
  });
  for (let attempt = 0; attempt < CHECK_ATTEMPTS; attempt += 1) {
    if (await isInFront(processId)) return;
    await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
  }
  throw new Error(`The app with process ${processId} did not come to the front`);
};
