// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { aiAgentRouter } from '.';

/**
 * Pins the router's public procedure paths and query/mutation kinds.
 */
describe('aiAgentRouter procedures', () => {
  const procedures = (aiAgentRouter as any)._def.procedures as Record<string, any>;

  it('exposes exactly the expected procedure paths', () => {
    expect(Object.keys(procedures).sort()).toEqual(expected().map(([name]) => name));
  });

  it.each(expected())('%s is a %s', (name, type) => {
    expect(procedures[name]._def.type).toBe(type);
  });
});

function expected(): Array<[name: string, type: 'mutation' | 'query']> {
  return [
    ['beginLocalHeteroRunFee', 'mutation'],
    ['beginServerDefaultHeterogeneousOperation', 'mutation'],
    ['cancelLocalHeteroRunWaiter', 'mutation'],
    ['cancelQueuedRun', 'mutation'],
    ['cancelServerDefaultHeterogeneousOperation', 'mutation'],
    ['cancelWorktreeTurn', 'mutation'],
    ['createClientGroupAgentTaskThread', 'mutation'],
    ['createClientTaskThread', 'mutation'],
    ['describeServerDefaultHeterogeneousModel', 'mutation'],
    ['execAgent', 'mutation'],
    ['execAgents', 'mutation'],
    ['execGroupAgent', 'mutation'],
    ['execSubAgentTask', 'mutation'],
    ['finishLocalHeteroRunFee', 'mutation'],
    ['finishServerDefaultHeterogeneousOperation', 'mutation'],
    ['getAgentInterventionReview', 'mutation'],
    ['getAgentInterventionReviewBySource', 'mutation'],
    ['getHeteroInterventionReview', 'mutation'],
    ['getOperationStatus', 'query'],
    ['getOperationStreamHistory', 'query'],
    ['getPendingInterventions', 'query'],
    ['getServerDefaultHeterogeneousCapability', 'query'],
    ['getSubAgentTaskStatus', 'query'],
    ['heartbeatLocalHeteroRun', 'mutation'],
    ['heteroFinish', 'mutation'],
    ['heteroIngest', 'mutation'],
    ['heteroToolExec', 'mutation'],
    ['heteroToolSearch', 'mutation'],
    ['interruptTask', 'mutation'],
    ['issueGatewayUserToken', 'query'],
    ['listClientLlmWaits', 'query'],
    ['measureLocalHeteroRun', 'mutation'],
    ['processHumanIntervention', 'mutation'],
    ['refreshGatewayToken', 'query'],
    ['refreshHeteroOperationToken', 'mutation'],
    ['releaseSubAgentLlmRelay', 'mutation'],
    ['reportHeteroControlResult', 'mutation'],
    ['reportHeteroRunAccount', 'mutation'],
    ['resolveAgentIntervention', 'mutation'],
    ['resolveAgentInterventionBySource', 'mutation'],
    ['resolveHeteroIntervention', 'mutation'],
    ['resumeClientLlmWait', 'mutation'],
    ['retryWorktreeTurn', 'mutation'],
    ['returnHeteroSteer', 'mutation'],
    ['scheduleAgentRun', 'mutation'],
    ['setHeteroCollaborationMode', 'mutation'],
    ['setHeteroPermissionMode', 'mutation'],
    ['setQueuedMessages', 'mutation'],
    ['startExecution', 'mutation'],
    ['stopHeteroBackgroundTask', 'mutation'],
    ['stopPendingApproval', 'mutation'],
    ['submitHeteroIntervention', 'mutation'],
    ['submitWorktreeTurn', 'mutation'],
    ['updateClientTaskThreadStatus', 'mutation'],
    ['waitHeteroSteer', 'mutation'],
    ['waitInterventionResponse', 'query'],
  ];
}
