import debug from 'debug';
import pMap from 'p-map';

import type { LobeChatDatabase } from '@/database/type';
import { ReferenceKnowledgeService } from '@/server/services/agentSignal/services/referenceKnowledge';
import { SelfEvolutionRouteService } from '@/server/services/agentSignal/services/selfEvolutionRoute';

import type { PersistableObservation } from './ingestion';

const log = debug('lobe-server:expertise-route');

interface RouteScope {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

interface RouteRun {
  agentId: string;
  /** `<reflectionKey>:<domainId>`; the observation's index completes its decision key. */
  keyPrefix: string;
  topicId: string;
}

/**
 * Routes each observation through the unified self-evolution router before it is stored.
 *
 * Reference data (prices, sizes, codes, contacts) the router places under `knowledge` with
 * confidence goes to the agent's reference document instead of becoming a lesson: it has no
 * pass or violation to count. Everything else is stored as before; where the router would have
 * sent it (a procedure → skill, a fact about the user → memory) is only recorded for now.
 *
 * A router or document failure keeps the observation as a lesson, so an outage never loses one.
 * `record` is returned rather than run, so the decisions are written after the run they rest on.
 */
export const routeObservations = async <T extends PersistableObservation>(
  scope: RouteScope,
  run: RouteRun,
  observations: T[],
): Promise<{ lessons: T[]; record: () => Promise<void> }> => {
  if (!SelfEvolutionRouteService.enabled || observations.length === 0) {
    return { lessons: observations, record: async () => {} };
  }
  const router = new SelfEvolutionRouteService(scope.db, scope.userId, scope.workspaceId);
  const text = (observation: T) =>
    [observation.title, observation.reasoning].filter(Boolean).join('。');
  const decisions = await pMap(
    observations,
    (observation) =>
      router.decide(text(observation), { agentId: run.agentId, topicId: run.topicId }),
    { concurrency: 4 },
  );

  const knowledge = observations.filter((_, index) =>
    SelfEvolutionRouteService.routesTo(decisions[index], 'knowledge'),
  );
  let diverted = false;
  if (knowledge.length > 0) {
    try {
      await new ReferenceKnowledgeService(scope.db, scope.userId, scope.workspaceId).append(
        run.agentId,
        knowledge.map((observation) => ({
          date: new Date().toISOString().slice(0, 10),
          text: observation.title,
        })),
      );
      diverted = true;
    } catch (error) {
      log('reference knowledge write failed for topic %s: %O', run.topicId, error);
    }
  }
  const isDiverted = (index: number) =>
    diverted && SelfEvolutionRouteService.routesTo(decisions[index], 'knowledge');

  return {
    lessons: observations.filter((_, index) => !isDiverted(index)),
    record: async () => {
      await pMap(
        observations,
        (observation, index) =>
          router.record(decisions[index], {
            acted: isDiverted(index) ? 'knowledge' : undefined,
            agentId: run.agentId,
            externalId: `expertise:${run.keyPrefix}:${index}`,
            legacyTarget: 'expertise',
            origin: 'expertise',
            text: text(observation),
            topicId: run.topicId,
          }),
        { concurrency: 4 },
      );
    },
  };
};
