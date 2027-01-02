'use client';

import { defineFixtures, single, variants } from './_helpers';

export default defineFixtures({
  identifier: 'builtin-user-memory',
  fixtures: {
    addActivityMemory: single({
      args: {
        details: 'Went through the build log together and split the slow step in two.',
        summary: 'Cut the build from nine minutes to four.',
        tags: ['build'],
        title: 'Faster builds',
        withActivity: {
          associatedSubjects: [{ name: 'Lin', type: 'person' }],
          feedback: 'Glad it no longer blocks reviews.',
          narrative: 'Paired with Lin to find out why the build was slow.',
          status: 'completed',
          type: 'work',
        },
      },
    }),
    addContextMemory: single({
      args: {
        details: 'The new site replaces the docs and the blog.',
        summary: 'Rebuilding the website before the spring launch.',
        tags: ['website'],
        title: 'Website rebuild',
        withContext: {
          currentStatus: 'ongoing',
          description: 'Rebuilding the website before the spring launch.',
          scoreImpact: 0.8,
          scoreUrgency: 0.6,
          title: 'Website rebuild',
          type: 'project',
        },
      },
    }),
    addIdentityMemory: single({
      args: {
        summary: 'Leads the frontend team.',
        tags: ['work'],
        title: 'Frontend lead',
        withIdentity: {
          description: 'Leads the frontend team and reviews most interface changes.',
          relationship: 'self',
          role: 'Frontend lead',
          scoreConfidence: 0.9,
          type: 'professional',
        },
      },
    }),
    addPreferenceMemory: single({
      args: {
        details: 'Prefer route-based previews for UI verification over isolated screenshots.',
        summary: 'Use reusable local preview routes for internal QA.',
        tags: ['workflow', 'frontend'],
        title: 'Preview workflow preference',
        withPreference: {
          appContext: {
            app: 'LobeHub Desktop',
            feature: 'Builtin tool rendering',
            surface: '/devtools',
          },
          conclusionDirectives:
            'Keep fixtures close to the route and update them when new renders land.',
          originContext: {
            actor: 'Frontend engineer',
            applicableWhen: 'Adding or refactoring tool renders',
            scenario: 'Need to verify many cards at once',
            trigger: 'A screenshot or local QA request comes in',
          },
          suggestions: ['Add a preview fixture before shipping a new render.'],
          type: 'workflow',
        },
      },
    }),
    listUserMemories: variants([
      {
        args: { layer: 'context', page: 1, pageSize: 20 },
        label: 'Has results',
        pluginState: {
          hasMore: true,
          items: [
            {
              content: 'Rebuilding the website before the spring launch.',
              id: 'context_devtools_1',
              status: 'ongoing',
              title: 'Website rebuild',
              type: 'project',
            },
            {
              content: 'Migrating legacy build scripts to Vite.',
              id: 'context_devtools_2',
              status: 'completed',
              title: 'Build migration',
              type: 'project',
            },
          ],
          layer: 'context',
          page: 1,
          pageSize: 20,
          total: 25,
        },
      },
      {
        args: { layer: 'context', page: 1, pageSize: 20 },
        label: 'No results',
        pluginState: {
          hasMore: false,
          items: [],
          layer: 'context',
          page: 1,
          pageSize: 20,
          total: 0,
        },
      },
    ]),
    searchUserMemory: variants([
      {
        label: 'Has results',
        pluginState: {
          activities: [
            {
              feedback: 'The page made local validation much easier.',
              id: 'activity_devtools',
              narrative: 'Implemented a dev-only /devtools route for builtin render previews.',
              notes: 'Devtools preview route',
              tags: ['preview', 'devtools'],
              type: 'engineering',
            },
          ],
          preferences: [
            {
              conclusionDirectives:
                'Prefer reusable preview infrastructure for repeated UI checks.',
              id: 'preference_devtools',
              tags: ['workflow'],
              title: 'Preview harness preference',
            },
          ],
        },
      },
      {
        label: 'No results',
        pluginState: {
          activities: [],
          preferences: [],
        },
      },
    ]),
  },
});
