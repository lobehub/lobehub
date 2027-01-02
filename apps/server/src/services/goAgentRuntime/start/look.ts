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
import { timeFunctions, timePart } from '@/server/utils/workTimings';

import type { LookAgain } from '../host/refresh';
import { type LiveFacts, sealToolRun } from '../host/runtime';
import { toolState } from '../host/toolRun';
import { logWhenSlow, slowReadMs } from '../slowWork';
import { type Materials, sandboxMaterials, summaryOf } from './materials';
import { digestOf, promptContext, shownFacts } from './refresh';

/** A list this turn already used, which no later request may start from. */
const outdated = {} as never;

/** As the engine reads it: without what is not set. */
// eslint-disable-next-line unicorn/prefer-structured-clone -- a clone would keep what is not set
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * What the previous engine looks up before every request and what no call of the
 * turn has to have changed: the sandbox, the facts the request shows, and after a
 * summary of the history the documents and skills the prompt lists.
 */
export const contextLooker = (db: LobeChatDatabase): LookAgain => {
  const look = lookUp(db);
  return (call, deployment) =>
    logWhenSlow('The facts were looked at slowly', slowReadMs, () => look(call, deployment));
};

const lookUp =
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
      cacheTtlMs: look.cacheTtlMs ?? cacheEconomicsForProvider(step.provider).ttlMs,
      messages,
      visibleMessages: visibleMessageIds.map((id) => ({ id, role: 'user' })),
    };

    const sandbox = createSandboxContextResolver({ agentId, ctx, state, turn: indexTurn });
    const providers = timeFunctions(
      createServerContextFactProviders({ ctx, documentIndexTurn: indexTurn, state }),
    );
    const { listAgentDocumentChanges } = providers;
    // A request without its tools tells nothing of the sandbox.
    let told = false as boolean;
    const ofSandbox = <T extends unknown[], R>(read: ((...args: T) => R) | undefined) =>
      read &&
      ((...args: T) => {
        told = true;
        return read(...args);
      });
    // A summary brings the documents anew, whatever they were.
    const shown = await shownFacts(db, turn, {
      ...look,
      facts: look.facts?.filter((name) => !relist || name !== 'agentDocuments'),
    });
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
        listSandboxFiles: ofSandbox(providers.listSandboxFiles),
        resolveSandboxPersistence: ofSandbox(providers.resolveSandboxPersistence),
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
    const { changesByMessage: changes, tail } = await timePart('sandboxContext', () =>
      sandbox.finish(),
    );
    const found = plain(sandboxMaterials(facts.variables, { changes, snapshot, tail }));
    const sealed = (live: Partial<LiveFacts>) =>
      sealToolRun(deployment, operation.id, { ...run, live: { ...run.live!, ...live } });
    const patch: Partial<Pick<Materials, 'lookup' | 'sandbox'>> = {
      ...(told && snapshot && !isEqual(found, before) && { sandbox: found }),
    };
    if (!relist) {
      if (shown)
        return {
          ...patch,
          ...(Object.keys(shown.input).length > 0 && { input: shown.input }),
          toolRun: await sealed(shown.live),
        };
      return Object.keys(patch).length > 0 ? patch : undefined;
    }

    const { agentDocumentChanges, agentDocuments } = facts;
    const activated = new Map(relist.activatedSkills.map((skill) => [skill.identifier, skill]));
    const skills = (run.plan?.skills?.skills ?? []).map(
      (skill) => activated.get(skill.identifier) ?? skill,
    );
    const enabledSkills =
      relist.agentMode &&
      skillsFromSnapshot(
        skills,
        await timePart('skillIndex', () =>
          resolveServerSkillIndex({ agentId, ctx, skills, state, turn: indexTurn }),
        ),
      );
    return {
      ...patch,
      input: {
        ...shown?.input,
        agentDocumentChanges: agentDocumentChanges ?? null,
        agentDocuments: agentDocuments ?? null,
        ...(enabledSkills && {
          skillChanges: null,
          skillsConfig: enabledSkills.length > 0 ? { enabledSkills } : null,
        }),
      },
      lookup: { compressionId: summaryOf(messages) },
      ...(run.live && {
        toolRun: await sealed({
          sent: {
            ...(shown?.live.sent ?? run.live.sent),
            agentDocuments: digestOf('agentDocuments', agentDocuments),
          },
          // These may be made from others than the ones before.
          shownDocuments: undefined,
        }),
      }),
    };
  };
