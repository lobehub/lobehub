import type { AgentState } from '@lobechat/agent-runtime';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { builtinTools } from '@lobechat/builtin-tools';
import { ChannelIdentifier } from '@lobechat/const';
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

/**
 * The instructions tools have for a run without anybody to answer them, which loses the APIs that
 * always wait for a person (`lobe-creds`' form): `channel` for one that can still ask with a card
 * in its Channel, `alone` for any other.
 */
export function restrictedInstructions(state: AgentState) {
  const tools = state.operationToolSet;
  const manifestOf = (identifier: string) =>
    tools?.manifestMap[identifier] ?? tools?.deferredManifestMap?.[identifier];
  const channelApis = manifestOf(ChannelIdentifier)?.api.map(({ name }) => name) ?? [];

  const instructions = builtinTools.flatMap(({ identifier, resolveRestrictedManifest }) => {
    const manifest = manifestOf(identifier);
    if (!manifest || !resolveRestrictedManifest) return [];
    const apis = manifest.api
      .filter(({ humanIntervention }) => humanIntervention !== 'always')
      .map(({ name }) => name);
    if (apis.length === manifest.api.length) return [];
    const text = (offered: string[]) =>
      resolveRestrictedManifest({
        allowedApiNames: apis,
        channelApis: offered,
        restriction: 'unattended',
      })?.systemRole;
    const alone = text([]);
    return alone ? [[identifier, { alone, apis, channel: text(channelApis) }] as const] : [];
  });
  return instructions.length ? Object.fromEntries(instructions) : undefined;
}
