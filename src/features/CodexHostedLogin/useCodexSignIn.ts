import { useCallback, useEffect, useRef, useState } from 'react';

import { codexHostedLoginService } from '@/services/codexHostedLogin';
import { useAgentQuotaStore } from '@/store/agentQuota';

export type CodexSignInState =
  | { step: 'requesting' }
  | { step: 'code'; userCode: string; verificationUri: string }
  | { account: string | null; step: 'done' }
  | { reason: 'expired' | 'failed'; step: 'error' };

/** One failed poll is usually the network; this many in a row is not. */
const MAX_POLL_FAILURES = 3;

/**
 * Asks for a code when mounted, then waits for the person to enter it at OpenAI. Unmounting stops
 * waiting, and a code nobody waits for is worthless.
 */
export const useCodexSignIn = () => {
  const [state, setState] = useState<CodexSignInState>({ step: 'requesting' });
  // Each attempt has its own id: a poll still in flight must not settle a later attempt.
  const attempt = useRef(0);

  const start = useCallback(async () => {
    const current = ++attempt.current;
    const stale = () => attempt.current !== current;
    const wait = (seconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, seconds * 1000);
      });

    setState({ step: 'requesting' });
    try {
      const code = await codexHostedLoginService.start();
      if (stale()) return;
      setState({
        step: 'code',
        userCode: code.userCode,
        verificationUri: code.verificationUri,
      });

      const deadline = Date.now() + code.expiresIn * 1000;
      let failures = 0;
      while (Date.now() < deadline) {
        await wait(code.interval);
        if (stale()) return;
        const result = await codexHostedLoginService.poll(code.deviceCode).catch(() => {
          failures += 1;
          if (failures >= MAX_POLL_FAILURES) throw new Error('Codex sign-in poll failed');
        });
        // The login is stored whether or not the dialog is still open.
        if (result?.status === 'success') void useAgentQuotaStore.getState().refreshCodexLogin();
        if (stale()) return;
        if (!result) continue;
        failures = 0;
        if (result.status === 'success') {
          setState({ account: result.account?.email ?? null, step: 'done' });
          return;
        }
        if (result.status === 'denied') throw new Error('Codex sign-in was denied');
        if (result.status === 'expired') break;
      }
      setState({ reason: 'expired', step: 'error' });
    } catch {
      if (!stale()) setState({ reason: 'failed', step: 'error' });
    }
  }, []);

  useEffect(() => {
    void start();
    return () => {
      attempt.current += 1;
    };
  }, [start]);

  return { restart: start, state };
};
