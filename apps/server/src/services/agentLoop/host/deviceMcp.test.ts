// @vitest-environment node
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { deviceGateway } from '@/server/services/deviceGateway';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, executeResult, request, seed, services, storedByGo } from './host.testHelper';
import { toolRunFacts } from './runtime';
import { ToolHost } from './toolHost';

const views = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: class {
    resolveToolSets = async () => [
      {
        id: 'c',
        identifier: 'apps',
        isEnabled: true,
        mcpConnectionType: 'stdio',
        metadata: {},
        toolIdentifier: 'apps',
        workspaceId: null,
      },
    ];
  },
}));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/server/services/mcp/featureGate', () => ({
  isMcpAppsEnabled: async () => views.enabled,
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeMcpCall: vi.fn(), isConfigured: true },
}));
vi.mock('@/server/services/deviceGateway/deviceChannels', () => ({
  resolveMcpClientKinds: async () => ['cli'],
  resolveMcpDeviceFeatures: async () => ['apps'],
}));
vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: async () => undefined,
}));

const db = await getTestDB();
const manifest = {
  api: [{ description: '', name: 'show', parameters: {} }],
  identifier: 'apps',
  meta: {},
  type: 'mcp',
};
const facts = toolRunFacts({
  operationToolSet: {
    enabledToolIds: ['apps'],
    manifestMap: {
      apps: {
        ...manifest,
        connector: { id: 'c', identifier: 'apps' },
        mcpParams: { args: ['server.mjs'], command: 'node', name: 'apps', type: 'stdio' },
      },
    },
    sourceMap: { apps: 'mcp' },
    tools: [],
  },
} as never);

/** Go sends the call of a device's MCP server here and stores what it gets back. */
const run = async () =>
  storedByGo(
    await executeResult(
      new ToolHost(services(db)),
      await request(facts, {
        apiName: 'show',
        argumentsJson: '{}',
        identifier: 'apps',
        manifestJson: JSON.stringify({ ...manifest, connector: { id: 'c', identifier: 'apps' } }),
        source: 'mcp',
        step: { device: { id: 'laptop' } as never, deviceScope: 'personal' },
      }),
    ),
  );

type Block = Record<string, unknown>;
const text = (value: string): Block => ({ text: value, type: 'text' });
const answer = (content: string, blocks: Block[], structuredContent: unknown, state = {}) =>
  vi.mocked(deviceGateway.executeMcpCall).mockResolvedValue({
    content,
    state: { content: blocks, structuredContent, ...state },
    success: true,
  });

beforeEach(async () => {
  await seed(db);
  views.enabled = true;
  vi.mocked(deviceGateway.executeMcpCall).mockReset();
});
afterAll(() => clean(db));

// The cases of `mcpModelContent.test.ts` and `deviceMcpApps.test.ts`
const base64 = Buffer.alloc(30_720, 7).toString('base64');
const copyOf = (block: Block) => ({ ...block, _meta: null, annotations: null });
const png = { data: 'mcp/images/a.png', mimeType: 'image/png', type: 'image' };
const link = '![](https://files.example.com/a.png)';
const pngCopy = copyOf({ ...png, data: base64 });
const pretty = JSON.stringify({ items: [{ id: 1 }], total: 1 }, null, 2);
it.each<[string, string, Block[], unknown, string]>([
  ['only structured output', '', [], { temperature: 20 }, '{"temperature":20}'],
  [
    'structured output the text lacks',
    'Sunny',
    [text('Sunny')],
    { temperature: 20 },
    'Sunny\n\n{"temperature":20}',
  ],
  [
    'text that already serializes it',
    `Found 1 item\n\n${pretty}`,
    [text('Found 1 item'), text(pretty)],
    JSON.parse(pretty),
    `Found 1 item\n\n${pretty}`,
  ],
  ['a returned str', 'Sunny', [text('Sunny')], { result: 'Sunny' }, 'Sunny'],
  ['a returned int', '42', [text('42')], { result: 42 }, '42'],
  ['a returned list[str]', 'a\n\nb', [text('a'), text('b')], { result: ['a', 'b'] }, 'a\n\nb'],
  [
    'a returned list of text and image',
    `caption\n\n${link}`,
    [text('caption'), png],
    { result: [copyOf(text('caption')), pngCopy] },
    `caption\n\n${link}`,
  ],
  ['a returned image', link, [png], pngCopy, link],
  [
    'another value under result',
    'Sunny',
    [text('Sunny')],
    { result: 'Rainy' },
    'Sunny\n\n{"result":"Rainy"}',
  ],
  [
    'a list in another order',
    'a\n\nb',
    [text('a'), text('b')],
    { result: ['b', 'a'] },
    'a\n\nb\n\n{"result":["b","a"]}',
  ],
  [
    'base64 only the structured output has',
    'Done',
    [text('Done')],
    { sound: { data: base64, media_type: 'audio/wav', type: 'base64' } },
    'Done\n\n{"sound":{"data":"[base64 omitted]","media_type":"audio/wav","type":"base64"}}',
  ],
])('gives the model %s once', async (_, content, blocks, structured, expected) => {
  answer(content, blocks, structured);
  expect((await run()).content).toBe(expected);
});

it('leaves structured output to a view, unless the view is dropped', async () => {
  const view = { mcpApp: { resourceUri: 'ui://apps/view' } };
  answer('shown', [text('shown')], { temperature: 20 }, view);
  const shown = await run();
  expect(shown.content).toBe('shown');
  expect(shown.state).toMatchObject({
    mcpApp: { relayDeviceId: 'laptop', resourceUri: 'ui://apps/view' },
    structuredContent: { temperature: 20 },
  });

  views.enabled = false;
  await seed(db);
  const plain = await run();
  expect(plain.content).toBe('shown\n\n{"temperature":20}');
  expect(plain.state).not.toHaveProperty('mcpApp');
});

it('keeps the text of a device client that sends no state', async () => {
  vi.mocked(deviceGateway.executeMcpCall).mockResolvedValue({ content: 'ok', success: true });
  expect((await run()).content).toBe('ok');
});
