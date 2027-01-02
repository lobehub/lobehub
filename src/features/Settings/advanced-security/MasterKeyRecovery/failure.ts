import { MASTER_KEY_FAILURE_KEYS } from '../MasterKey';
import type { RecoveryFailure } from '../useMasterKeyRecovery';

/** What is shown for a failure. For a mismatch that depends on what did not match. */
export const recoveryFailureKey = (failure: RecoveryFailure, kind: 'code' | 'passkey') => {
  if (failure === 'mismatch')
    return kind === 'code'
      ? ('deviceSecurity.recovery.code.mismatch' as const)
      : ('deviceSecurity.recovery.passkey.mismatch' as const);
  return MASTER_KEY_FAILURE_KEYS[failure];
};
