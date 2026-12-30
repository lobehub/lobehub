'use client';

import { defineFixtures, single, variants } from './_helpers';

export default defineFixtures({
  identifier: 'builtin-skill-store',
  fixtures: {
    importFromMarket: single({
      content: 'preview-builder',
      pluginState: {
        name: 'preview-builder',
        status: 'created',
        success: true,
      },
    }),
    importSkill: variants([
      {
        content: 'preview-builder',
        label: 'Updated',
        pluginState: {
          description: 'Scaffold and maintain internal preview routes for UI checks.',
          name: 'preview-builder',
          status: 'updated',
          success: true,
        },
      },
      {
        content: 'No SKILL.md found at this address.',
        label: 'Failed',
        pluginState: { success: false },
      },
    ]),
    searchSkill: single({
      pluginState: {
        items: [
          {
            category: 'Engineering',
            description: 'Scaffold and maintain internal preview routes for UI checks.',
            identifier: 'preview-builder',
            installCount: 128,
            name: 'Preview Builder',
            repository: 'https://github.com/lobehub/preview-builder',
            summary: 'Reusable preview harness workflows.',
            version: '0.3.1',
          },
          {
            category: 'Writing',
            description: 'Checks release notes against the merged changes.',
            identifier: 'release-notes',
            installCount: 1,
            name: 'Release Notes',
          },
        ],
      },
    }),
  },
});
