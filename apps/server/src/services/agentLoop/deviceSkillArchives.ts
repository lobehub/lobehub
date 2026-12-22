import { AgentModel } from '@/database/models/agent';
import { AgentSkillModel } from '@/database/models/agentSkill';
import { FileModel } from '@/database/models/file';
import type { LobeChatDatabase } from '@/database/type';
import type { ClaimResponse } from '@/server/modules/AgentLoop/proto/action_pb';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { FileService } from '@/server/services/file';
import { requiresLibraryOptIn } from '@/server/services/toolExecution/serverRuntimes/librarySkillGate';
import {
  resolveSkillActivationResources,
  type SkillActivationContext,
} from '@/server/services/toolExecution/serverRuntimes/skillActivation';
import { canonicalUserSkillIdentifier } from '@/server/services/userSkill';

import { builtinContext } from './builtinContext';
import type { HostSources } from './sources';
import { type LockedTurn, revoked } from './state';

type Archive = { zipHash: string; url: string };

// Resolve under the same actor and Agent gates as activateSkill. Nothing
// supplied in tool arguments selects an archive or its download origin.
async function archives(context: SkillActivationContext) {
  const { userId, serverDB, agentId, workspaceId, activatedSkills } = context;
  if (!agentId || !activatedSkills?.length) return [];
  const agentVisibility = await new AgentModel(serverDB, userId, workspaceId).getAgentVisibility(
    agentId,
  );
  const resources = await resolveSkillActivationResources({ ...context, agentVisibility });
  if (resources.workspaceId !== workspaceId) revoked();
  const catalog = new AgentSkillModel(serverDB, userId, workspaceId, agentId);
  const files = new FileModel(serverDB, userId, workspaceId);
  const service = new FileService(serverDB, userId, workspaceId);
  const keys = new Map<string, string>();
  for (const ref of activatedSkills) {
    if (canonicalUserSkillIdentifier(ref.name)) {
      const skill = await resources.loadUserSkill(ref.name);
      if (!skill) revoked();
      if (skill.archive) {
        keys.delete(skill.archive.fileHash);
        keys.set(skill.archive.fileHash, skill.archive.url);
      }
      continue;
    }
    const skill = await catalog.findByName(ref.name);
    if (ref.id && skill?.id !== ref.id) revoked();
    if (!skill) continue;
    if (
      !resources.isSkillReachable(skill.identifier) ||
      (requiresLibraryOptIn(skill) && !resources.isLibrarySkillReachable(skill.identifier))
    )
      revoked();
    if (!skill.zipFileHash) continue;
    const item = await files.checkHash(skill.zipFileHash);
    if (!item.isExist || !item.url) revoked();
    keys.delete(skill.zipFileHash);
    keys.set(skill.zipFileHash, item.url);
  }
  if (keys.size > 32) revoked();
  const result: Archive[] = [];
  for (const [zipHash, key] of keys) {
    const url = await service.getFullFileUrl(key, 120);
    if (!url) revoked();
    result.push({ url, zipHash });
  }
  return result;
}

/** A transient part of a single claim. Capture only trusted activation
 * identities under the lock. Resolve files after commit, once, outside
 * Redis control, plan storage, receipts and public views. */
export class DeviceSkillGrant {
  private context?: SkillActivationContext;
  constructor(private readonly db: LobeChatDatabase) {}
  async capture(turn: LockedTurn, plan: Plan, definition: ToolDefinition, sources?: HostSources) {
    const { row } = turn;
    if (!row.agentId || !row.topicId || !sources?.canUseDeviceSkill) revoked();
    const input = await builtinContext(turn, plan, definition, sources);
    if (input.activeDeviceId !== definition.target) revoked();
    if (!input.activatedSkills?.length) return;
    this.context = {
      ...input,
      serverDB: this.db,
      userId: row.userId,
      workspaceId: row.workspaceId ?? undefined,
      agentId: row.agentId,
      topicId: row.topicId,
      operationId: row.id,
    };
  }

  async attach(grant: ClaimResponse) {
    const context = this.context;
    this.context = undefined;
    if (!context || !grant.deviceArgumentsJson || grant.alreadyDispatched) return grant;
    // An unavailable archive must fail this dispatch. A replay of the same
    // claim can probe a receipt only, never obtain a fresh set of URLs.
    const command = JSON.parse(grant.deviceArgumentsJson);
    grant.deviceArgumentsJson = undefined;
    try {
      const wire = JSON.stringify({ ...command, __loopSkill: await archives(context) });
      if (Buffer.byteLength(wire) <= 256 * 1024 && Date.now() < Number(grant.expiresAtMs))
        grant.deviceArgumentsJson = wire;
    } catch {
      // The worker turns a missing grant into a non-executed failure.
      // Archive provider errors can contain signed URLs.
    }
    return grant;
  }
}
