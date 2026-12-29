'use client';

import { defineFixtures, single, variants } from './_helpers';

export default defineFixtures({
  identifier: 'lobe-task',
  fixtures: {
    createTask: single({
      args: {
        assigneeAgentId: 'researcher-agent',
        instruction:
          'Compare the three pricing pages and list where ours is harder to read. Quote the exact lines.',
        name: 'Review pricing pages',
        parentIdentifier: 'T-12',
        priority: 2,
      },
      pluginState: {
        identifier: 'T-18',
        name: 'Review pricing pages',
        parentIdentifier: 'T-12',
        priority: 2,
        status: 'backlog',
        success: true,
        taskId: 'task-18',
      },
    }),
    createTasks: variants([
      {
        args: {
          tasks: [
            { instruction: 'Write the outline first.', name: 'Draft the launch post', priority: 1 },
            { instruction: 'Three sizes, light and dark.', name: 'Export the cover image' },
            { instruction: 'Ask support for the top questions.', name: 'Collect FAQ entries' },
          ],
        },
        label: 'One failed',
        pluginState: {
          failed: 1,
          results: [
            { identifier: 'T-21', name: 'Draft the launch post', success: true },
            { identifier: 'T-22', name: 'Export the cover image', success: true },
            {
              error: 'Unknown label: Marketing',
              name: 'Collect FAQ entries',
              success: false,
            },
          ],
          succeeded: 2,
        },
      },
    ]),
    editTask: single({
      args: {
        addDependencies: ['T-9'],
        assigneeAgentId: 'builder-agent',
        identifier: 'T-18',
        instruction: 'Compare the three pricing pages, then propose a new layout for ours.',
        priority: 1,
      },
      pluginState: { identifier: 'T-18', success: true },
    }),
    runTask: single({
      args: { identifier: 'T-18', prompt: 'Start with the mobile layout.' },
      pluginState: { identifier: 'T-18', success: true, topicId: 'topic-18' },
    }),
    runTasks: single({
      args: { identifiers: ['T-21', 'T-22', 'T-23'] },
      pluginState: {
        failed: 1,
        results: [
          { identifier: 'T-21', success: true },
          { identifier: 'T-22', success: true },
          { error: 'The task is already running', identifier: 'T-23', success: false },
        ],
        succeeded: 2,
      },
    }),
    setTaskVerify: single({
      args: {
        enabled: true,
        identifier: 'T-18',
        maxIterations: 3,
        requirement: 'Every claim quotes the line it comes from.',
      },
      pluginState: { enabled: true, identifier: 'T-18', success: true },
    }),
  },
});
