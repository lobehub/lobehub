'use client';

import type { GroupFlowStep } from '@lobechat/types';

import { defineFixtures, single, variants } from './_helpers';

const points: GroupFlowStep = {
  agentIds: ['agt-miles'],
  id: 'points',
  instruction: 'List three points the launch post must make.',
  title: 'Three key points',
  type: 'agents',
};

const draft: GroupFlowStep = {
  agentIds: ['agt-harper', 'agt-yuki'],
  id: 'draft',
  instruction: 'Harper writes the post, Yuki suggests three titles.',
  title: 'Draft and titles',
  type: 'agents',
};

const review: GroupFlowStep = {
  agentIds: ['agt-lao-zhou'],
  id: 'review',
  instruction: 'Check the post and the titles.',
  onFail: { backTo: 'draft', maxRetries: 2 },
  passCriteria: 'At most 120 words, no exaggerated title.',
  title: 'Review',
  type: 'agents',
};

const steps = [points, draft, review];

export default defineFixtures({
  identifier: 'builtin-group-management',
  fixtures: {
    broadcast: single({
      args: {
        instruction:
          'Everyone review one tool render section and flag any empty states that look broken.',
      },
    }),
    executeAgentTask: single({
      args: {
        instruction: 'Verify the `/devtools` route works in desktop development mode.',
        timeout: 1_800_000,
        title: 'Desktop smoke check',
      },
    }),
    executeAgentTasks: single({
      args: {
        tasks: [
          {
            agentId: 'researcher-agent',
            instruction: 'Check which render entries still fall back to empty-state samples.',
            title: 'Fixture audit',
          },
          {
            agentId: 'builder-agent',
            instruction:
              'Verify router gating and ensure production builds cannot navigate to /devtools.',
            title: 'Route audit',
          },
        ],
      },
    }),
    // The run card reads the run from the conversation it stands in. Without one
    // it stays empty, so only the title row shows here.
    runFlowStep: single({
      args: { stepId: 'draft' },
      pluginState: { flow: { attempt: 1, runId: 'run-demo', stepId: 'draft', steps } },
    }),
    speak: single({
      args: {
        instruction:
          'Summarize the preview harness approach in two short sentences for the issue update.',
      },
    }),
    updateFlow: variants([
      {
        args: { steps },
        label: 'New flow',
        pluginState: {
          after: { flow: { steps }, limits: {} },
          before: { flow: null, limits: null },
          type: 'updateFlow',
        },
      },
      {
        args: { steps: [points, { ...draft, agentIds: ['agt-harper'] }] },
        label: 'Changed flow',
        pluginState: {
          after: {
            flow: { steps: [points, { ...draft, agentIds: ['agt-harper'] }] },
            limits: { maxCost: 1 },
          },
          before: { flow: { steps }, limits: {} },
          type: 'updateFlow',
        },
      },
    ]),
  },
});
