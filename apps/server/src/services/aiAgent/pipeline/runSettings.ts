import {
  onDemandBuiltinToolIds,
  resolveUninstalledBuiltinTools,
  type UninstalledBuiltinToolsScope,
} from '@lobechat/builtin-tools';
import { legacyBuiltinSkillIds } from '@lobechat/mecha/builtinSkillGate';
import debug from 'debug';

import type { AgentConfigWithId } from '@/server/services/agent';

import type { RunFacts } from '../runFacts';
import { timezoneFromSettings } from '../sentAt';
import type { AgentShareGate } from '../shareGate/types';

const log = debug('lobe-server:ai-agent-service');

export interface RunSettingsInput {
  agentConfig: AgentConfigWithId;
  isolatedVisitorUserId?: string;
  runFacts: RunFacts;
  shareGate?: AgentShareGate;
  workspaceId?: string;
}

export interface RunSettings {
  enableExpertise: boolean;
  globalMemoryEnabled: boolean;
  uninstalledBuiltinIds: string[];
  userTimezone?: string;
}

/** Resolve the run's memory, expertise and timezone settings from the user's rows. */
export const resolveRunSettings = async ({
  agentConfig,
  isolatedVisitorUserId,
  runFacts,
  shareGate,
  workspaceId,
}: RunSettingsInput): Promise<RunSettings> => {
  if (isolatedVisitorUserId) {
    const settings = await runFacts.userSettings(isolatedVisitorUserId).catch((error) => {
      log('execAgent: failed to fetch visitor settings: %O', error);
      return undefined;
    });
    return {
      enableExpertise: false,
      globalMemoryEnabled: false,
      uninstalledBuiltinIds: [],
      userTimezone: timezoneFromSettings(settings),
    };
  }
  // Agent-level memory config takes priority; fallback to user-level setting
  const agentMemoryEnabled = agentConfig.chatConfig?.memory?.enabled;
  let globalMemoryEnabled = agentMemoryEnabled ?? false;
  let enableExpertise = false;
  // A failed settings read cannot confirm any optional builtin is installed.
  let uninstalledBuiltinIds = [...onDemandBuiltinToolIds, ...legacyBuiltinSkillIds];
  let userTimezone: string | undefined;
  try {
    const settings = await runFacts.userSettings();
    uninstalledBuiltinIds = resolveUninstalledBuiltinTools(
      settings?.tool as UninstalledBuiltinToolsScope | undefined,
      workspaceId,
    );
    const memorySettings = settings?.memory as { enabled?: boolean } | undefined;

    globalMemoryEnabled = agentMemoryEnabled ?? memorySettings?.enabled !== false;

    // Timezone drives the session-date placeholder rendered back to whoever
    // is actually conversing. In a share-visitor run that is the VISITOR,
    // not the creator whose settings this block otherwise reads — memory /
    // expertise intentionally stay creator-scoped below (gated by
    // `allowReadMemory`), but the timezone has no such gate and must not
    // leak the creator's own setting into a visitor's turn.
    if (shareGate) {
      userTimezone = timezoneFromSettings(await runFacts.userSettings(shareGate.visitorUserId));
    } else {
      userTimezone = timezoneFromSettings(settings);
    }
  } catch (error) {
    log('execAgent: failed to fetch user settings: %O', error);
  }
  try {
    const preference = await runFacts.userPreference();
    enableExpertise = preference?.lab?.enableSelfLearning === true;
  } catch (error) {
    console.error('Failed to resolve expertise injection Lab preference:', error);
  }
  // Share visitors only get the creator's memory (persona + learned
  // expertise) when the share explicitly allows it — both surfaces would
  // otherwise leak the creator's personal context into visitor turns.
  if (shareGate && !shareGate.shareConfig.allowReadMemory) {
    globalMemoryEnabled = false;
    enableExpertise = false;
  }

  return { enableExpertise, globalMemoryEnabled, uninstalledBuiltinIds, userTimezone };
};
