import { spawn } from 'node:child_process';

import { createLogger } from '@/utils/logger';

import { BRING_APP_FORWARD_SCRIPT } from './frontApp';

const logger = createLogger('modules:computerUse:returnWatcher');

/**
 * JXA run by `osascript`: waits for the first input after `actionEndedAt`, and
 * then puts the person's app back in front, unless the person already left the
 * agent's app themselves.
 */
const WATCH_SCRIPT = `${BRING_APP_FORWARD_SCRIPT}
ObjC.import('AppKit');
ObjC.import('unistd');
function run(argv) {
  const [personPid, agentPid, actionEndedAt] = argv.map(Number);
  const parentPid = $.getppid();
  const isInputNew = () =>
    Date.now() - $.CGEventSourceSecondsSinceLastEventType(0, 0xffffffff) * 1000 > actionEndedAt + 50;
  do {
    if ($.getppid() !== parentPid) return 'orphaned';
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.02));
  } while (!isInputNew());
  if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== agentPid) return 'left';
  const code = bringAppForward(personPid);
  return code === 0 ? 'returned' : 'failed ' + code;
}
`;

export interface ReturnWatch {
  /** When the last AUV action ended, in epoch milliseconds: later input is a person's. */
  actionEndedAt: number;
  agentProcessId: number;
  personProcessId: number;
}

/**
 * Gives the front back the moment the person touches the keyboard or mouse.
 *
 * AUV can do this too, but only after a second, in which eight letters of a
 * fast typist went to the wrong window. This takes about a tenth of that,
 * because it reads the input clock and sets the front app in one warm process.
 *
 * Returns a function that stops watching.
 */
export const watchForReturn = (watch: ReturnWatch): (() => void) => {
  const args = [watch.personProcessId, watch.agentProcessId, watch.actionEndedAt].map(String);
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH_SCRIPT, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = (chunk: Buffer) => logger.debug('Return watcher:', chunk.toString().trim());
  child.stdout.on('data', log);
  child.stderr.on('data', log);
  child.on('error', (error) => logger.warn('Return watcher did not start:', error));
  return () => {
    child.kill();
  };
};
