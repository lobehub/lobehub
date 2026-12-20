import { create } from '@bufbuild/protobuf';
import { WORKSPACE_SLUG_MAX, WORKSPACE_SLUG_PATTERN } from '@lobechat/const';
import { agentIdentityPrompt, formatSentAtTag, workspaceContextPrompt } from '@lobechat/prompts';
import { SentAtMetadataSchema } from '@lobechat/types';

import { WorkspaceModel } from '@/database/models/workspace';
import { appEnv } from '@/envs/app';
import { MaterialSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { PlanDeps } from './plan';
import { version } from './sources';

/** This identity is agent data, not a role granted to a user-editable name. */
export function agentProfile(agent: { name?: string | null; title?: string | null }) {
  return agentIdentityPrompt({ name: agent.name, title: agent.title });
}

/** Only the configured application origin and the authorized route slug
 * belong in the system link instructions. Never include a workspace name,
 * query string, inbound Host header, credential or share creator route. */
export function routeInstructions(appUrl?: string, scope?: { slug?: string | null }) {
  const slug = scope?.slug;
  if (scope && (!slug || slug.length > WORKSPACE_SLUG_MAX || !WORKSPACE_SLUG_PATTERN.test(slug)))
    return '';
  let origin: string | undefined;
  if (appUrl && URL.canParse(appUrl)) {
    const url = new URL(appUrl);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
      origin = url.origin;
  }
  return workspaceContextPrompt({ appUrl: origin, workspace: slug ? { slug } : undefined });
}

export async function linkInstructions({
  db,
  userId,
  workspaceId,
}: Pick<PlanDeps, 'db' | 'userId' | 'workspaceId'>) {
  if (!workspaceId) return routeInstructions(appEnv.APP_URL);
  const workspace = await new WorkspaceModel(db, userId).findById(workspaceId);
  return routeInstructions(appEnv.APP_URL, { slug: workspace?.slug });
}

/** Replay the server-owned stamp as a text part of its own user message.
 * This keeps old unstamped messages byte-stable and never changes storage. */
export function messageTimestamp(id: string, metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || !('sentAt' in metadata)) return;
  const sent = SentAtMetadataSchema.safeParse(metadata.sentAt);
  if (!sent.success) return;
  const text = formatSentAtTag(sent.data);
  if (!text) return;
  const value = { id: 'sent-at:' + id, origin: 'sent-at', kind: 'text', text };
  return create(MaterialSchema, { ...value, version: version(value) });
}
