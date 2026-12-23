import { Code, ConnectError } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { records } from './execution';
import { type HistoryRef, readHistory } from './historySnapshot';
import type { HostSources } from './sources';
import { decode, sha256, UnrecoverableLaunchError } from './state';

export { UnrecoverableLaunchError } from './state';

export type Launch = {
  branchId: string;
  causeId: string;
  plan: string;
  digest: string;
  sources?: HostSources;
  hostContext?: string;
  history?: HistoryRef;
};

// The private plan survives a replica replacement. Its mutable sources and
// authorization are checked against the business database on every use.
export async function findLaunch(db: LobeChatDatabase, turnId: string) {
  const launch = (await records(db, turnId).get<Launch>('launch', 'plan'))?.data;
  if (!launch) return;
  return decodeLaunch(launch);
}

export function decodeLaunch(launch: Launch) {
  if (!launch.plan || sha256(launch.plan) !== launch.digest)
    throw new UnrecoverableLaunchError('Missing or invalid launch plan');
  return { ...launch, plan: decode(PlanSchema, launch.plan) };
}

export async function readLaunch(db: LobeChatDatabase, turnId: string) {
  const launch = await findLaunch(db, turnId);
  if (!launch) throw new ConnectError('Missing or invalid launch plan', Code.FailedPrecondition);
  return launch;
}

/** The history this turn was admitted with. Absent only until the first
 * projection of a turn the engine started by itself. */
export async function readTurnHistory(db: LobeChatDatabase, turnId: string) {
  const launch = (await records(db, turnId).get<Launch>('launch', 'plan'))?.data;
  return launch?.history && readHistory(db, turnId, launch.history);
}
