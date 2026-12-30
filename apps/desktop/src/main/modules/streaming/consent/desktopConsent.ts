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
 * Asks the person at this Mac. `show` opens the dialog and resolves with the clicked button's
 * index; aborting its signal closes the dialog, which then resolves as cancelled.
 */
export const askDesktopConsent = async (
  show: (signal: AbortSignal) => Promise<number>,
  timeoutMs = CONSENT_TIMEOUT_MS,
): Promise<ConsentChoice> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const index = await show(controller.signal);
    if (controller.signal.aborted) return 'deny';
    return CONSENT_BUTTONS[index] ?? 'deny';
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

/**
 * Decides whether a viewer may stream this Mac's desktop: an allowed viewer presenting its
 * credential passes at once, anyone else is asked.
 */
export const createDesktopAuthorizer =
  (deps: { ask: (viewerName: string) => Promise<ConsentChoice>; viewers: UnattendedViewers }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
  ): Promise<DesktopConsentResult> => {
    if (deps.viewers.verify(viewerDeviceId, credential)) return { granted: true };
    const choice = await deps.ask(viewerName);
    if (choice === 'deny') return { granted: false };
    if (choice === 'allow') return { granted: true };
    return { credential: deps.viewers.issue(viewerDeviceId, viewerName), granted: true };
  };
