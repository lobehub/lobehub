import {
  CONSOLE_USER_SCRIPT,
  parseConsoleUser,
  type RemoteControlAccount,
  type RemoteControlCondition,
  remoteControlCondition,
  remoteControlFacts,
  setRemoteControlFacts,
} from './remoteControlCondition';
import type { WindowsRemoteControl } from './remoteControlLink';
import {
  refreshRemoteControlService,
  type RemoteControlServiceState,
  remoteControlServiceState,
} from './remoteControlService';
import { reusableInstall, type RunFile, runFile } from './remoteControlSetup';

/** Why a running service does not stream for this account, for the switch's status line. */
export type RemoteControlIssue = 'otherAccount' | 'otherUser' | 'outdated';

export interface RemoteControlHostDeps {
  /** How long after the publisher's link drops to look at who is at the console. */
  consoleCheckDelayMs?: number;
  log: (message: string) => void;
  pinned: () => RemoteControlAccount | undefined;
  remote: WindowsRemoteControl;
  /** Sends this device's registration again: what it tells viewers changed. */
  reregister: () => void;
  run?: RunFile;
  secret: () => string | undefined;
}

/**
 * Keeps what this PC tells viewers about remote control in step with what is true now: the service
 * runs for the account signed in, the publisher speaks this app's protocol, and the Windows user at
 * the console is the one it serves. The publisher's link dropping while the service runs is how a
 * switch to another Windows user shows here; the console is then looked at once to tell that from
 * the publisher restarting.
 */
export const createRemoteControlHost = (deps: RemoteControlHostDeps) => {
  const run = deps.run ?? runFile;
  let registered: RemoteControlCondition | undefined;
  let consoleTimer: NodeJS.Timeout | undefined;

  const sync = (force = false) => {
    setRemoteControlFacts({
      accountMatches: reusableInstall({
        account: deps.remote.account,
        pinned: deps.pinned,
        secret: deps.secret,
      }),
      otherProtocol: deps.remote.supervisor.speaksOtherProtocol,
      // The publisher runs only for the user it serves: while it answers, they are at the console.
      ...(deps.remote.supervisor.isReady && { otherUser: false }),
    });
    const condition = remoteControlCondition();
    if (!force && condition === registered) return;
    if (condition !== registered) deps.log(`remote control for viewers: ${condition}`);
    registered = condition;
    deps.reregister();
  };

  const checkConsole = async () => {
    const { output } = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      CONSOLE_USER_SCRIPT,
    ]);
    const who = parseConsoleUser(output);
    if (!who) return;
    setRemoteControlFacts({ otherUser: who === 'other' });
    sync();
  };

  /** After the link changed, or the session was locked or unlocked. */
  const watchConsole = () => {
    clearTimeout(consoleTimer);
    if (deps.remote.supervisor.isReady) return;
    if (remoteControlServiceState() !== 'running' || !remoteControlFacts().accountMatches) return;
    consoleTimer = setTimeout(() => void checkConsole(), deps.consoleCheckDelayMs ?? 3000);
  };

  const changed = () => {
    sync();
    watchConsole();
  };

  return {
    changed,
    /** Reads the service again, then brings viewers up to date. */
    refresh: async () => {
      const state = await refreshRemoteControlService();
      changed();
      return state;
    },
    /** Sends the registration again whatever changed: the user turned it on or off. */
    reregister: () => sync(true),
    status: (state: RemoteControlServiceState) => {
      sync();
      const { accountMatches } = remoteControlFacts();
      const condition = remoteControlCondition(state);
      let issue: RemoteControlIssue | undefined;
      if (state === 'running' && !accountMatches) issue = 'otherAccount';
      else if (condition === 'otherUser') issue = 'otherUser';
      else if (condition === 'outdated') issue = 'outdated';
      return { issue, startsWithoutPrompt: state === 'stopped' && accountMatches };
    },
  };
};

export type RemoteControlHost = ReturnType<typeof createRemoteControlHost>;
