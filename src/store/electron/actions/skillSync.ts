import { isDesktop } from '@lobechat/const';
import type {
  LocalSkillContent,
  SkillSyncDownloadParams,
  SkillSyncOutcome,
  SkillSyncRemoveParams,
  SkillSyncSnapshot,
  SkillSyncSwitchParams,
  SkillSyncUploadParams,
} from '@lobechat/electron-client-ipc';

import { createReplicaSlice, recordLens, type ReplicaSyncResult } from '@/libs/replica';
import { electronSkillSyncService } from '@/services/electron/skillSync';
import { type StoreSetter } from '@/store/types';

import { localSkillResource, SKILL_SYNC_KEY, skillSyncResource } from '../projection';
import { type ElectronStore } from '../store';

type Setter = StoreSetter<ElectronStore>;
export const skillSyncSlice = (set: Setter, get: () => ElectronStore, _api?: unknown) =>
  new ElectronSkillSyncActionImpl(set, get, _api);

export class ElectronSkillSyncActionImpl {
  readonly #content;
  readonly #snapshot;

  constructor(set: Setter, get: () => ElectronStore, _api?: unknown) {
    void _api;
    this.#content = createReplicaSlice(localSkillResource, {
      actionPrefix: 'localSkill',
      fetcher: (dir) => electronSkillSyncService.readSkill(dir),
      get,
      set,
      stateKey: 'localSkillReplica',
      view: recordLens<ElectronStore, LocalSkillContent>('localSkillMap'),
    });
    this.#snapshot = createReplicaSlice(skillSyncResource, {
      actionPrefix: 'skillSync',
      fetcher: () => electronSkillSyncService.getSnapshot(),
      get,
      set,
      stateKey: 'skillSyncReplica',
      view: recordLens<ElectronStore, SkillSyncSnapshot>('skillSyncMap'),
    });
  }

  /** Fetch orchestration only; read the value through `skillSyncSelectors`. */
  useFetchSkillSync = (enabled: boolean): ReplicaSyncResult =>
    this.#snapshot.useSync(isDesktop && enabled ? SKILL_SYNC_KEY : null);

  /** Fetch orchestration only; read the value through `skillSyncSelectors.localContent`. */
  useFetchLocalSkill = (dir: string | undefined): ReplicaSyncResult =>
    this.#content.useSync(isDesktop && dir ? dir : null);

  refreshSkillSync = async (): Promise<void> => {
    await this.#snapshot.fetch(SKILL_SYNC_KEY, { fresh: true });
  };

  setSkillAutoSync = async (enabled: boolean): Promise<void> => {
    await this.#snapshot.optimistic(
      SKILL_SYNC_KEY,
      (snapshot) => snapshot && { ...snapshot, autoSync: enabled, lastError: undefined },
      () => electronSkillSyncService.setAutoSync(enabled),
    );
  };

  syncSkillsNow = async (): Promise<SkillSyncOutcome[]> => electronSkillSyncService.syncNow();

  uploadLocalSkills = async (params: SkillSyncUploadParams): Promise<SkillSyncOutcome[]> =>
    electronSkillSyncService.upload(params);

  /** The switches answer at once; what the CLI refused is put back by the refresh after it. */
  switchSkillAgents = async (params: SkillSyncSwitchParams): Promise<SkillSyncOutcome[]> => {
    const chosen = new Set<string>(params.agents);
    const skills = new Set(params.skills);
    let outcomes: SkillSyncOutcome[] = [];
    await this.#snapshot.optimistic(
      SKILL_SYNC_KEY,
      (snapshot) =>
        snapshot && {
          ...snapshot,
          entries: snapshot.entries.map((entry) =>
            !params.onlyAbsent && (skills.has(entry.name) || (entry.id && skills.has(entry.id)))
              ? {
                  ...entry,
                  agents: entry.agents?.map((agent) =>
                    chosen.has(agent.id) ? { ...agent, on: params.on } : agent,
                  ),
                }
              : entry,
          ),
        },
      async () => {
        outcomes = await electronSkillSyncService.switchAgents(params);
      },
    );
    return outcomes;
  };

  removeLocalSkills = async (params: SkillSyncRemoveParams): Promise<SkillSyncOutcome[]> =>
    electronSkillSyncService.remove(params);

  downloadSkillsHere = async (params: SkillSyncDownloadParams): Promise<SkillSyncOutcome[]> =>
    electronSkillSyncService.download(params);
}

export type ElectronSkillSyncAction = Pick<
  ElectronSkillSyncActionImpl,
  keyof ElectronSkillSyncActionImpl
>;
