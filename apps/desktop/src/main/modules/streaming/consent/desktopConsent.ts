import type { PeerIdentities } from '../identity/peerIdentities';
import type { UnattendedViewers } from './unattendedViewers';

export type ConsentChoice = 'allow' | 'always' | 'deny';

/** Unanswered for this long counts as a refusal. */
export const CONSENT_TIMEOUT_MS = 30_000;

/**
 * Button order of the consent dialog. Deny comes first so it is the default and the cancel
 * answer: Return, Escape, closing the dialog and the timeout all refuse.
 */
export const CONSENT_BUTTONS: readonly ConsentChoice[] = ['deny', 'allow', 'always'];

/**
 * Asks the person at this Mac. `show` opens the dialog with `choices` as its buttons and resolves
 * with the clicked one's index; aborting its signal closes the dialog, which then resolves as
 * cancelled.
 */
export const askDesktopConsent = async (
  show: (signal: AbortSignal) => Promise<number>,
  choices: readonly ConsentChoice[] = CONSENT_BUTTONS,
  timeoutMs = CONSENT_TIMEOUT_MS,
): Promise<ConsentChoice> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const index = await show(controller.signal);
    if (controller.signal.aborted) return 'deny';
    return choices[index] ?? 'deny';
  } catch {
    return 'deny';
  } finally {
    clearTimeout(timer);
  }
};

export interface DesktopConsentResult {
  /** Issued when the user allowed this viewer from now on; the viewer keeps it. */
  credential?: string;
  granted: boolean;
}

/** What the viewer's signed descriptions showed in this session (see sessions/sessionIdentity). */
export interface ConsentIdentity {
  /** The viewer asked to compare digits: it is trusting this Mac's changed key again. */
  confirmCode?: boolean;
  /** The six digits both screens show, once both ends signed. */
  pairingCode?: string;
  /** The key the viewer signed with; absent when it did not sign. */
  peerKey?: string;
  status: 'changed' | 'unsigned' | 'verified';
}

/** What the consent dialog shows. */
export interface ConsentPrompt {
  /** The six digits to compare with the viewer's screen, when this dialog trusts a key. */
  code?: string;
  /**
   * `ask`: the usual question; `changed`: the viewer signs with another key than it used to;
   * `confirm`: the viewer asked to compare digits.
   */
  kind: 'ask' | 'changed' | 'confirm';
  /** "Always allow" is offered only to a viewer both screens can compare digits with. */
  offerAlways: boolean;
  /** The viewer did not sign its session: an older LobeHub, or someone stripping its signature. */
  unverified: boolean;
  viewerName: string;
}

/**
 * Decides whether a viewer may stream this Mac's desktop. A viewer allowed from now on passes at
 * once, if it presents its credential in a session it signed with the key it was allowed with;
 * anyone else is asked. Whenever the answer trusts a key (always allow, a key that changed, or a
 * viewer comparing digits), both screens show the same six digits first, and `onCode` tells the
 * viewer to show its own.
 */
export const createDesktopAuthorizer =
  (deps: {
    ask: (prompt: ConsentPrompt) => Promise<ConsentChoice>;
    /** After "always allow" on the usual question: were the digits on both screens the same? */
    confirmCode: (viewerName: string, code: string) => Promise<boolean>;
    peers?: Pick<PeerIdentities, 'pin' | 'upgrade'>;
    viewers: UnattendedViewers;
  }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
    identity: ConsentIdentity = { status: 'unsigned' },
    onCode?: () => void,
  ): Promise<DesktopConsentResult> => {
    const key = identity.status === 'unsigned' ? undefined : identity.peerKey;
    if (
      identity.status === 'verified' &&
      !identity.confirmCode &&
      deps.viewers.verify(viewerDeviceId, credential, key)
    )
      return { granted: true };

    const code = key ? identity.pairingCode : undefined;
    const kind =
      identity.status === 'changed'
        ? 'changed'
        : identity.status === 'verified' && identity.confirmCode
          ? 'confirm'
          : 'ask';
    const codeShown = kind !== 'ask' && !!code;
    if (codeShown) onCode?.();
    const choice = await deps.ask({
      ...(codeShown && { code }),
      kind,
      offerAlways: !!code,
      unverified: identity.status === 'unsigned',
      viewerName,
    });
    if (choice === 'deny') return { granted: false };

    if (codeShown) {
      // Allowing after seeing the digits says they matched: trust the key they were made from.
      if (kind === 'changed') deps.peers?.pin(viewerDeviceId, key!, Date.now(), 'code');
      else deps.peers?.upgrade(viewerDeviceId, key!);
    } else if (choice === 'always') {
      if (!code) return { granted: true };
      onCode?.();
      if (!(await deps.confirmCode(viewerName, code))) return { granted: false };
      deps.peers?.upgrade(viewerDeviceId, key!);
    }
    if (choice !== 'always' || !key) return { granted: true };
    return { credential: deps.viewers.issue(viewerDeviceId, viewerName, key), granted: true };
  };
