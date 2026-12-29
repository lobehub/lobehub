import type { AgentState } from '@lobechat/agent-runtime';
import {
  CredsApiName,
  CredsManifest,
  resolveCredsRestrictedManifest,
} from '@lobechat/builtin-tool-creds';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { ChannelApiName } from '@lobechat/const';
import type { UserToolConfig } from '@lobechat/types';

import { UserModel } from '@/database/models/user';
import { WidgetModel } from '@/database/models/widget';
import type { LobeChatDatabase } from '@/database/type';
import { holdsMailFromOutside } from '@/server/services/agentRuntime/AgentRuntimeService/serverInterventionAudits';

import type { ToolRunFacts } from '../host/runtime';

export interface PolicyScope {
  db: LobeChatDatabase;
  topicId?: string;
  trigger?: string;
  userId: string;
  workspaceId?: string;
}

const uuid = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/g;

/** IDs the model can have learned from these messages. */
export const mentionedIds = (messages: unknown) => [
  ...new Set(JSON.stringify(messages ?? []).match(uuid)),
];

/** What the rules of single tools need to decide whether a call waits for approval. */
export async function buildPolicy(
  scope: PolicyScope,
  { plan, tools }: Pick<ToolRunFacts, 'plan' | 'tools'>,
  ids: string[],
) {
  const { db, userId, workspaceId } = scope;
  const hasWidgets = tools.knownIds.includes(DashboardIdentifier);
  const [holdEmail, versions, grants] = await Promise.all([
    holdsMailFromOutside(scope),
    hasWidgets && ids.length > 0 ? new WidgetModel(db, userId, workspaceId).findVersions(ids) : [],
    hasWidgets
      ? new UserModel(db, userId)
          .getUserSettings()
          .then((settings) => (settings?.tool as UserToolConfig | null)?.widgetDryRunGrants)
      : undefined,
  ]);
  return {
    holdEmail,
    widgetGrants: grants ?? undefined,
    widgets: versions.map(({ id, manifest, widgetId, workspaceId: owner }) => ({
      manifest: { env: manifest?.env, network: manifest?.network },
      version: id,
      widget: widgetId,
      workspaceId: owner,
    })),
    // Paths outside it need approval. It stays the agent's own setting even on
    // a device with another directory.
    workingDirectory: plan?.workingDirectory,
  };
}

/** The instructions `lobe-creds` has for a run without anybody to fill in its form. */
export function restrictedInstructions(state: AgentState) {
  const tools = state.operationToolSet;
  const { identifier } = CredsManifest;
  if (!tools?.manifestMap[identifier] && !tools?.deferredManifestMap?.[identifier]) return;

  const apis = CredsManifest.api
    .map(({ name }) => name)
    .filter((name) => name !== CredsApiName.requestCredsInput);
  const text = (channelApis: string[]) =>
    resolveCredsRestrictedManifest({
      allowedApiNames: apis,
      channelApis,
      restriction: 'unattended',
    })?.systemRole;
  return {
    [identifier]: { alone: text([]), apis, channel: text([ChannelApiName.requestCredential]) },
  };
}
