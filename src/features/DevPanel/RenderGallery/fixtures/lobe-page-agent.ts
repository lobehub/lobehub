'use client';

import { defineFixtures, single } from './_helpers';

export default defineFixtures({
  identifier: 'builtin-page-agent',
  meta: {
    description: 'Page Agent inspector previews for document operations.',
    title: 'Page Agent',
  },
  apiList: [
    {
      description: 'Run a shell command against the current page.',
      name: 'bash',
    },
    {
      description: 'Initialize a new document with markdown content.',
      name: 'initPage',
    },
    {
      description: 'Edit the title of the current document.',
      name: 'editTitle',
    },
    {
      description: 'Read the structured XML content of the page.',
      name: 'getPageContent',
    },
    {
      description: 'Insert, modify, or remove document nodes.',
      name: 'modifyNodes',
    },
    {
      description: 'Find-and-replace text across the document.',
      name: 'replaceText',
    },
  ],
  fixtures: {
    bash: single({
      args: { command: "sed -i 's/Draft/Final/' /doc.xml" },
      content: "/doc.xml: 1 modified, 0 inserted, 0 removed; changes await the user's review.",
      pluginState: {
        changed: true,
        exitCode: 0,
        success: true,
      },
    }),
    initPage: single({
      args: {
        markdown:
          '# Devtools Render Gallery\n\nA development-only preview surface for every builtin tool render.\n\n- Inspector previews mirror the chat title bar.\n- Body segments switch between Render, Streaming, Placeholder, and Intervention.\n',
      },
      partialArgs: {
        markdown:
          '# Devtools Render Gallery\n\nA development-only preview surface for every builtin tool render.\n\n- Inspector previews mirror the chat title bar.\n- Body segments are still streaming',
      },
      pluginState: { nodeCount: 6 },
    }),
    editTitle: single({
      args: { title: 'Devtools Render Gallery — Builtin Tool Previews' },
      pluginState: { previousTitle: 'Devtools Render Gallery' },
    }),
    getPageContent: single({
      args: {},
      pluginState: { nodeCount: 12 },
      content:
        '<doc><heading id="h-1">Devtools Render Gallery</heading><para id="p-1">Preview every registered builtin tool component.</para></doc>',
    }),
    modifyNodes: single({
      args: {
        operations: [
          { action: 'insert', afterId: 'h-1', litexml: '<p>Updated description.</p>' },
          { action: 'modify', litexml: '<p id="p-2">Now mentions Segmented body tabs.</p>' },
          { action: 'remove', id: 'p-3' },
        ],
      },
      pluginState: {
        results: [
          { action: 'insert', success: true },
          { action: 'modify', error: 'The paragraph no longer exists', success: false },
          { action: 'remove', success: true },
        ],
        successCount: 2,
        totalCount: 3,
      },
    }),
    replaceText: single({
      args: {
        isRegex: false,
        newText: 'Body segments',
        replaceAll: true,
        searchText: 'Body section',
      },
      pluginState: { replacements: 2 },
    }),
  },
});
