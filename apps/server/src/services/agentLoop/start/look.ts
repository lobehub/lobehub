import type { SandboxContextSnapshot } from '@lobechat/agent-runtime';
import { cacheEconomicsForProvider, skillsFromSnapshot } from '@lobechat/context-engine';
import type { AgentContextDocument } from '@lobechat/context-engine/agent-document';
import { gatherContextFacts } from '@lobechat/mecha';
import isEqual from 'fast-deep-equal';

import type { LobeChatDatabase } from '@/database/type';
import { contextFactRequest } from '@/server/modules/AgentRuntime/adapters/serverContextFacts';
import { resolveRunActiveDeviceId } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';
import { createServerContextFactProviders } from '@/server/modules/Mecha/ContextEngineering/providers';
import { createSandboxContextResolver } from '@/server/modules/Mecha/ContextEngineering/providers/sandboxContext';
import { resolveServerSkillIndex } from '@/server/modules/Mecha/ContextEngineering/providers/skillIndex';

import type { LookAgain } from '../host/refresh';
import { sealToolRun } from '../host/runtime';
import { toolState } from '../host/toolRun';
import { type Materials, sandboxMaterials, summaryOf } from './materials';
import { digest, promptContext } from './refresh';

/** A list this turn already used, which no later request may start from. */
const outdated = {} as never;

/** As the engine reads it: without what is not set. */
// eslint-disable-next-line unicorn/prefer-structured-clone -- a clone would keep what is not set
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * What the previous engine looks up before every request and what no call of the
 * turn has to have changed: the sandbox, and after a summary of the history the
 * documents and skills the prompt lists.
 */
export const contextLooker =
  (db: LobeChatDatabase): LookAgain =>
  async ({ look, ...turn }, deployment) => {
    const { enabledToolIds, messages, relist, sandbox: before, visibleMessageIds } = look;
    const { operation, run, step } = turn;
    const agentId = operation.agentId ?? undefined;
    let snapshot = before?.snapshot as SandboxContextSnapshot | undefined;
    const ctx = {
      ...promptContext(db, turn),
      bindSandboxContext: (next: SandboxContextSnapshot) => {
        snapshot = next;
      },
    };
    const state = toolState(turn);
    state.binding = {
      ...state.binding,
      agentDocumentIndex: outdated,
      sandboxContext: snapshot,
      skillIndex: outdated,
    };
    const indexTurn = {
      cacheTtlMs: cacheEconomicsForProvider(step.provider).ttlMs,
      messages,
      visibleMessages: visibleMessageIds.map((id) => ({ id, role: 'user' })),
    };

    const sandbox = createSandboxContextResolver({ agentId, ctx, state, turn: indexTurn });
    const providers = createServerContextFactProviders({
      ctx,
      documentIndexTurn: indexTurn,
      state,
    });
    const { listAgentDocumentChanges, listSandboxFiles, resolveSandboxPersistence } = providers;
    let documents: Promise<AgentContextDocument[] | undefined> | undefined;
    const facts = await gatherContextFacts(
      await contextFactRequest({
        activeDeviceId: resolveRunActiveDeviceId(state),
        ctx,
        enabledToolIds,
        executionTarget: run.plan?.execution?.target,
        messages: [],
        state,
      }),
      sandbox.wrap({
        listSandboxFiles,
        resolveSandboxPersistence,
        ...(relist && {
          listAgentDocumentChanges,
          listAgentDocuments: (id: string) => {
            documents = Promise.resolve(providers.listAgentDocuments?.(id));
            return documents;
          },
        }),
      }),
    );
    // Facts that cannot be read count as none. The list is kept, so it is asked for again.
    await documents;
    const { changesByMessage: changes, tail } = await sandbox.finish();
    const found = plain(sandboxMaterials(facts.variables, { changes, snapshot, tail }));
    const patch: Partial<Pick<Materials, 'lookup' | 'sandbox'>> = {
      // Without a snapshot this request tells nothing of it.
      ...(snapshot && !isEqual(found, before) && { sandbox: found }),
    };
    if (!relist) return Object.keys(patch).length > 0 ? patch : undefined;

    const { agentDocumentChanges, agentDocuments } = facts;
    const activated = new Map(relist.activatedSkills.map((skill) => [skill.identifier, skill]));
    const skills = (run.plan?.skills?.skills ?? []).map(
      (skill) => activated.get(skill.identifier) ?? skill,
    );
    const enabledSkills =
      relist.agentMode &&
      skillsFromSnapshot(
        skills,
        await resolveServerSkillIndex({ agentId, ctx, skills, state, turn: indexTurn }),
      );
    return {
      ...patch,
      input: {
        agentDocumentChanges: agentDocumentChanges ?? null,
        agentDocuments: agentDocuments ?? null,
        ...(enabledSkills && {
          skillChanges: null,
          skillsConfig: enabledSkills.length > 0 ? { enabledSkills } : null,
        }),
      },
      lookup: { compressionId: summaryOf(messages) },
      ...(run.live && {
        toolRun: await sealToolRun(deployment, operation.id, {
          ...run,
          live: {
            ...run.live,
            sent: { ...run.live.sent, agentDocuments: digest(agentDocuments) },
          },
        }),
      }),
    };
  };
