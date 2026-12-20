import { create } from '@bufbuild/protobuf';
import { PolicyLoad } from '@lobechat/agent-templates';
import { AGENT_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
import { agentShareDocumentAccessScope, ordinaryDocumentAccessScope } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { type Material, MaterialSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { AgentDocumentsService } from '../agentDocuments';
import {
  buildOperationSkillSet,
  collectSelectedSkillIds,
} from '../aiAgent/pipeline/operationSkillSet';
import type { RunSettings } from '../aiAgent/pipeline/runSettings';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { PlanDeps, PlanInput, PlanTurn } from './plan';
import { version } from './sources';

export function scopedDocuments(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  topicId: string,
) {
  const { shareGate } = params;
  const scope = shareGate
    ? agentShareDocumentAccessScope({
        shareId: shareGate.shareId,
        topicId,
        visitorUserId: shareGate.visitorUserId,
      })
    : ordinaryDocumentAccessScope;
  return new AgentDocumentsService(
    deps.db,
    deps.userId,
    deps.workspaceId,
    input.agentConfig.visibility,
    scope,
  );
}

function unavailable(source: string): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'A required ' + source + ' is unavailable or no longer authorized.',
  });
}

/** Only an explicit role, trusted run instruction or an agent-owned instruction
 * template may be placed in the system message. Imported text, snippets, skill
 * content and display names keep their source and remain untrusted data. */
export async function buildMaterials(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  turn: PlanTurn,
  settings: RunSettings,
  discovery?: ToolDiscoveryResult,
) {
  const { agentConfig: agent, resolvedAgentId } = input;
  const { db, userId, workspaceId, agentDocumentsService } = deps;
  const materials: Material[] = [];
  const add = (
    id: string,
    kind: string,
    text: string,
    origin: string,
    required = false,
    revision?: unknown,
  ) => {
    if (!text.trim()) {
      if (required) unavailable(kind);
      return;
    }
    const value = { id, kind, text, origin, required };
    materials.push(create(MaterialSchema, { ...value, version: version([value, revision]) }));
  };
  // resolveRunAgentConfig already appended the per-call instructions.
  let role = agent.systemRole ?? '';
  const request = params.instructions;
  if (request && (role === request || role.endsWith('\n\n' + request)))
    role = role.slice(0, -request.length).trimEnd();
  if (role.trim()) add('system', 'system', role, 'agent:' + resolvedAgentId, true);
  if (request?.trim()) add('request', 'instruction', request, 'run', true);

  // An exclusive host request (e.g. posting a reply on behalf of an
  // external participant) may carry Agent instructions, never any of its
  // sponsor's files, persona, skills or connector catalogue. Reprojection
  // observes the same boundary even if the Agent has since been edited.
  if (params.exclusivePluginIds) return materials;
  const docs = await agentDocumentsService.getAgentContextDocuments(resolvedAgentId);
  const catalog: string[] = [];
  for (const doc of docs) {
    if (doc.isFolder || doc.policyLoad === PolicyLoad.DISABLED) continue;
    const id = 'document:' + doc.documentId;
    if (doc.policyLoad !== PolicyLoad.ALWAYS) {
      catalog.push(JSON.stringify({ id, filename: doc.filename, description: doc.description }));
      continue;
    }
    if (!doc.content?.trim() && !doc.contentCharCount) continue;
    const trusted = doc.sourceType === AGENT_DOCUMENT_SOURCE_TYPE && doc.templateId === 'claw';
    const kind =
      trusted && doc.filename === 'IDENTITY.md'
        ? 'identity'
        : trusted && ['AGENTS.md', 'SOUL.md', 'TOOLS.md'].includes(doc.filename)
          ? 'instruction'
          : 'document';
    add(id, kind, doc.content ?? '', id, true, doc.updatedAt);
  }
  if (catalog.length) add('documents', 'catalog', catalog.join('\n'), 'agent:' + resolvedAgentId);
  if (!params.shareGate) {
    for (const kb of agent.knowledgeBases ?? []) {
      if (!kb.enabled) continue;
      if (!kb.id) unavailable('knowledge base');
      const id = 'knowledge:' + kb.id;
      add(
        id,
        'knowledge',
        JSON.stringify({ id: kb.id, name: kb.name, description: kb.description }),
        id,
        false,
        kb.updatedAt,
      );
    }
    for (const file of agent.files ?? []) {
      if (!file.enabled) continue;
      if (!file.id || !file.content?.trim()) unavailable('agent attachment');
      const id = 'file:' + file.id;
      add(
        id,
        'knowledge',
        JSON.stringify({
          name: file.name,
          content: file.content,
          originalCharCount: file.originalCharCount,
        }),
        id,
        true,
        file.updatedAt,
      );
    }
  }
  if (
    settings.globalMemoryEnabled &&
    (!params.shareGate || params.shareGate.shareConfig.allowReadMemory)
  ) {
    const persona = await new UserPersonaModel(db, userId).getLatestPersonaDocument();
    if (persona?.persona?.trim())
      add('persona', 'memory', persona.persona, 'persona', false, persona.version);
  }
  const selectedSkillIds = collectSelectedSkillIds(turn.priorMessages ?? [], [
    ...(input.inheritedSkillIds ?? []),
    ...(params.selectedSkillIds ?? []),
  ]);
  // A disabled skill from an old turn should disappear. Only an explicit
  // request on this turn requires the body to be available.
  if (discovery || selectedSkillIds.length) {
    const pool = await buildOperationSkillSet(
      {
        db,
        userId,
        workspaceId,
        agentDocumentsService,
        agentModel: new AgentModel(db, userId, workspaceId),
      },
      {
        agentConfig: agent,
        resolvedAgentId,
        agentPlugins: discovery?.agentPlugins ?? [],
        activeDeviceId: discovery?.activeDeviceId,
        executionPlan: discovery?.executionPlan,
        autoSkillIds: input.autoSkillIds ?? [],
        disabledPluginIds: input.disabledPluginIds ?? [],
        prompt: params.prompt,
        selectedSkillIds,
        shareGate: params.shareGate,
        taskId: input.operationTaskId,
        workspaceInit: { workspace: { instructions: [], skills: [] } },
      },
    );
    const current = new Set(params.selectedSkillIds);
    const activated = new Set([...(pool?.enabledPluginIds ?? []), ...selectedSkillIds]);
    const available: string[] = [];
    for (const skill of pool?.skills ?? []) {
      const id = 'skill:' + skill.identifier;
      if (skill.activated || activated.has(skill.identifier)) {
        add(id, 'skill', skill.content ?? '', id, current.has(skill.identifier));
        current.delete(skill.identifier);
      } else
        available.push(
          JSON.stringify({
            id: skill.identifier,
            name: skill.name,
            description: skill.description,
          }),
        );
    }
    if (current.size) unavailable('selected skill');
    if (available.length) add('skills', 'catalog', available.join('\n'), 'skills');
  }
  if (discovery?.connectorOwnershipNote)
    add('connector-scope', 'instruction', discovery.connectorOwnershipNote, 'connectors', true);
  return materials;
}
