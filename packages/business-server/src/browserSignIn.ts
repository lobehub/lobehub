/**
 * The browser of a conversation's sandbox (`lobe-browser` without a device), and signing in to
 * sites for it. The sandbox has no screen, so the user cannot sign in there; a deployment that can
 * show them a browser window overrides this module. The open-source build offers none, and the
 * browser then works signed out.
 */

export interface BrowserSignInScope {
  topicId: string;
  /** Whose sign-ins the browser carries. */
  userId: string;
  workspaceId?: string;
}

export interface BrowserSignInStateParams {
  /** The origin about to be opened; its local storage is included. */
  origin: string;
  /** Where in the sandbox to write the state. */
  path: string;
  /** Runs a shell command in the sandbox, with `agent-browser` ready to use. */
  run: (command: string) => Promise<{ exitCode?: number; output: string }>;
}

/** Errors thrown here are read by the model: say what failed and what to do next. */
export interface BrowserSignIns {
  /** Keeps what the user signed in to at `url`, once they confirmed. */
  finish: (url: string) => Promise<void>;
  forget: () => Promise<void>;
  /** Changes whenever the saved sign-ins do; `undefined` while there are none. */
  version: () => Promise<string | undefined>;
  /** Writes the saved sign-ins as an `agent-browser` state file. */
  writeState: (params: BrowserSignInStateParams) => Promise<void>;
}

/**
 * Whether runs of this user without a device may use the browser of their sandbox. Read while a run
 * resolves its tools, so it must not throw.
 */
export const isSandboxBrowserAvailable = async (_user: {
  userId: string;
  workspaceId?: string;
}): Promise<boolean> => true;

/** Whether runs of this user are offered `signIn`. Read while a run resolves its tools. */
export const isBrowserSignInAvailable = async (_user: {
  userId: string;
  workspaceId?: string;
}): Promise<boolean> => false;

export const getBrowserSignIns = async (
  _scope: BrowserSignInScope,
): Promise<BrowserSignIns | undefined> => undefined;
