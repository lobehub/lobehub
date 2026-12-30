'use client';

import { defineFixtures, single } from './_helpers';

const connector = { identifier: 'github', name: 'GitHub' };

const subscription = {
  arguments: { repository: 'lobehub/lobehub' },
  connector,
  deliversTo: 'thread',
  eventName: 'pull_request.opened',
  expiresAt: null,
  id: 'subscription-1',
  instructions: 'Read the change and list what needs a second look.',
  lastError: null,
  name: 'New pull requests',
  status: 'active',
};

export default defineFixtures({
  identifier: 'builtin-mcp-events',
  fixtures: {
    checkSubscription: single({ pluginState: { subscription } }),
    listEventTypes: single({
      pluginState: {
        errors: [{ connector: 'Notion', message: 'The connector is not signed in' }],
        eventTypes: [
          {
            connector,
            description: 'A pull request was opened in a repository.',
            name: 'pull_request.opened',
            subscribable: true,
          },
          {
            connector,
            description: 'A release was published.',
            name: 'release.published',
            subscribable: false,
          },
        ],
      },
    }),
    listSubscriptions: single({
      pluginState: {
        subscriptions: [
          subscription,
          {
            ...subscription,
            eventName: 'issues.labeled',
            id: 'subscription-2',
            instructions: 'Reply with the next step.',
            name: 'Bugs to triage',
          },
        ],
      },
    }),
    subscribeEvent: single({ pluginState: { subscription } }),
    unsubscribeEvent: single({
      pluginState: {
        eventName: subscription.eventName,
        name: subscription.name,
        removed: true,
        subscriptionId: subscription.id,
      },
    }),
  },
});
