import { readFileSync, renameSync, writeFileSync } from 'node:fs';

/** Shared by the commands of one container: `serve` writes it once LobeHub can take a run. */
export interface EvalState {
  apiKey: string;
  operationId?: string;
  /** Tables the run was given, which `result` returns. */
  tables?: string[];
  topicId?: string;
  url: string;
}

const STATE_FILE = process.env.LOBEHUB_EVAL_STATE || '/app/.eval.json';

export const readState = (): EvalState => JSON.parse(readFileSync(STATE_FILE, 'utf8'));

export const writeState = (state: EvalState) => {
  writeFileSync(`${STATE_FILE}.new`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${STATE_FILE}.new`, STATE_FILE);
};
