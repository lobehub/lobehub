import { create } from '@bufbuild/protobuf';
import { CLAW_POLICY, DocumentLoadPosition, PolicyLoad } from '@lobechat/agent-templates';
import { isGoalPrompt } from '@lobechat/builtin-tool-goal';
import { AGENT_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
import { filterDocumentsByRules, formatDocument } from '@lobechat/context-engine/agent-document';
import { agentShareDocumentAccessScope, ordinaryDocumentAccessScope } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { type Material, MaterialSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { AgentDocumentsService } from '../agentDocuments';
import { deferUnusedSkillsTool } from '../aiAgent/pipeline/deferUnusedSkillsTool';
import {
  buildOperationSkillSet,
  collectSelectedSkillIds,
} from '../aiAgent/pipeline/operationSkillSet';
import type { RunSettings } from '../aiAgent/pipeline/runSettings';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { agentProfile, linkInstructions } from './environment';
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

type DocumentRow = Awaited<ReturnType<AgentDocumentsService['getAgentContextDocuments']>>[number];

/** Template membership and source, never a filename or a user-selected
 * position alone, grant system placement. External documents stay data. */
function projectDocuments(docs: DocumentRow[], prompt?: string) {
  const catalog: string[] = [];
  const selected: {
    before: boolean;
    doc: DocumentRow;
    id: string;
    kind: string;
    priority: number;
    text: string;
  }[] = [];
  const context = { currentUserMessage: prompt, currentTime: new Date() };
  for (const doc of docs) {
    if (
      doc.isFolder ||
      doc.policyLoad === PolicyLoad.DISABLED ||
      doc.policyLoadPosition === DocumentLoadPosition.MANUAL
    )
      continue;
    const id = 'document:' + doc.documentId;
    const source = {
      id: doc.documentId,
      filename: doc.filename,
      loadRules: doc.loadRules,
      policyLoadFormat: doc.policyLoadFormat,
      content: doc.content,
    };
    if (!filterDocumentsByRules([source], context).length) continue;
    if (
      doc.policyLoad !== PolicyLoad.ALWAYS ||
      doc.policyLoadPosition === DocumentLoadPosition.ON_DEMAND
    ) {
      catalog.push(JSON.stringify({ id, filename: doc.filename, description: doc.description }));
      continue;
    }
    if (!doc.content?.trim()) {
      if (doc.contentCharCount) unavailable('document');
      continue;
    }
    const template =
      doc.sourceType === AGENT_DOCUMENT_SOURCE_TYPE && doc.templateId === CLAW_POLICY.id
        ? CLAW_POLICY.templates.find((entry) => entry.filename === doc.filename)
        : undefined;
    const kind = template
      ? doc.filename === 'IDENTITY.md'
        ? 'identity'
        : 'instruction'
      : 'document';
    const position =
      doc.policyLoadPosition === DocumentLoadPosition.BEFORE_SYSTEM ||
      doc.policyLoadPosition === DocumentLoadPosition.SYSTEM_APPEND
        ? doc.policyLoadPosition
        : template?.loadPosition;
    selected.push({
      before: !!template && position === DocumentLoadPosition.BEFORE_SYSTEM,
      doc,
      id,
      kind,
      priority: doc.loadRules?.priority ?? template?.loadRules?.priority ?? 999,
      text: formatDocument(source, context),
    });
  }
  selected.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { catalog: catalog.sort(), selected };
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
  let runSkillIds: string[] | undefined;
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
  const { catalog, selected } = projectDocuments(
    params.exclusivePluginIds
      ? []
      : await agentDocumentsService.getAgentContextDocuments(resolvedAgentId),
    params.prompt,
  );
  const insertDocuments = (beforeSystem: boolean) => {
    for (const { before, id, doc, kind, text, priority } of selected) {
      if (before !== beforeSystem) continue;
      add(id, kind, text, id, true, [
        doc.updatedAt,
        doc.templateId,
        doc.sourceType,
        before,
        priority,
      ]);
    }
  };
  insertDocuments(true);
  if (role.trim()) add('system', 'system', role, 'agent:' + resolvedAgentId, true);
  if (request?.trim()) add('request', 'instruction', request, 'run', true);

  // An exclusive host request (e.g. posting a reply on behalf of an
  // external participant) may carry Agent instructions, never any of its
  // sponsor's files, persona, skills or connector catalogue. Reprojection
  // observes the same boundary even if the Agent has since been edited.
  if (params.exclusivePluginIds) return { materials, runSkillIds };
  if (!params.shareGate) {
    if (!params.appContext?.groupId)
      add('agent-profile', 'agent-profile', agentProfile(agent), 'agent:' + resolvedAgentId);
    add('workspace-context', 'instruction', await linkInstructions(deps), 'application');
  }
  insertDocuments(false);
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
    // The same resolved pool must drive both the skill catalogue and
    // callable APIs. Defer only on positive evidence of an empty pool.
    if (discovery && !input.historicalSkillCalls) {
      deferUnusedSkillsTool({
        agentChatConfig: agent.chatConfig,
        allMessages: turn.priorMessages ?? [],
        exclusivePluginIds: params.exclusivePluginIds,
        isGoalTurn: isGoalPrompt(params.prompt),
        isShareRun: Boolean(params.shareGate),
        operationSkillSet: pool,
        toolSet: {
          activatableToolIds: [],
          enabledToolIds: discovery.toolsResult.enabledToolIds,
          executorMap: discovery.toolExecutorMap,
          manifestMap: discovery.toolManifestMap,
          sourceMap: discovery.toolSourceMap,
          tools: discovery.tools,
        },
      });
    }
    runSkillIds = pool?.skills.map((skill) => skill.identifier);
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
  return { materials, runSkillIds };
}
