export interface ShareRunResult {
  attribution?: string;
  errorType?: unknown;
  /** `refused` is an admission refusal the visitor can act on, such as a share limit. */
  outcome: 'error' | 'interrupted' | 'refused' | 'success';
  /** `admission`: the agent never ran. `run`: it started and reached a terminal state. */
  stage: 'admission' | 'run';
}

/** Optional business hook: count how shared agent runs end. Default: not counted. */
export const recordShareRunResult = (_result: ShareRunResult): void => {};
