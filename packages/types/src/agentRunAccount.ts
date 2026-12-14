export const RUN_ACCOUNT_METADATA_KEY = 'runAccount';

export type RunAccountSource =
  'auto' | 'device-choice' | 'device-login' | 'plan' | 'pool' | 'sandbox';

export type RunAccountSkipReason =
  | 'disabled'
  | 'exhausted'
  | 'expired'
  | 'inactive'
  | 'no-device'
  | 'no_credential'
  | 'offline'
  | 'outdated'
  | 'paused';

export interface RunAccountSkip {
  accountId?: string;
  purchaseId?: string;
  reason: RunAccountSkipReason;
}

export interface RunAccountHeadroom {
  session?: number;
  weekly?: number;
}

export interface RunAccountRecord {
  accountId?: string;
  candidates?: string[];
  deviceId?: string;
  headroom?: RunAccountHeadroom;
  poolId?: string;
  purchaseId?: string;
  reportedAt?: string;
  scheduledAt: string;
  skipped?: RunAccountSkip[];
  source: RunAccountSource;
  woke?: boolean;
}
