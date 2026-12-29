import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 5000;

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

/**
 * The process of the app in front. The list of windows cannot tell: an app
 * without an open window is in front too, and then no window has the focus.
 */
export const readFrontProcessId = async (): Promise<number | undefined> => {
  const options = { timeout: TIMEOUT_MS };
  const front = await execFileAsync('/usr/bin/lsappinfo', ['front'], options);
  const serial = front.stdout.trim();
  if (!serial) return undefined;
  const info = await execFileAsync('/usr/bin/lsappinfo', ['info', '-only', 'pid', serial], options);
  const processId = /"pid"\s*=\s*(\d+)/.exec(info.stdout)?.[1];
  return processId ? Number(processId) : undefined;
};

/** Brings an app forward by its process, for when it has no window to focus. */
export const bringAppForward = async (processId: number): Promise<void> => {
  const script = `${BRING_APP_FORWARD_SCRIPT}
function run(argv) {
  const code = bringAppForward(Number(argv[0]));
  if (code !== 0) throw new Error('AXFrontmost failed: ' + code);
}`;
  await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, String(processId)], {
    timeout: TIMEOUT_MS,
  });
};
