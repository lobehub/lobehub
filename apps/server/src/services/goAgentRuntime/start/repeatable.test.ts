// @vitest-environment node
import type { AgentState } from '@lobechat/agent-runtime';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { userConnectors, userConnectorTools, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { REPEATABLE_BUILTIN_APIS, repeatableTools } from './repeatable';

const userId = 'user_repeatable';
let db: LobeChatDatabase;
let connectorId: string;

const manifest = (identifier: string, names: string[], more: Partial<LobeToolManifest> = {}) =>
  ({
    api: names.map((name) => ({ description: '', name, parameters: {} })),
    identifier,
    meta: {},
    type: 'builtin',
    ...more,
  }) as LobeToolManifest;
const stateOf = (operationToolSet: Record<string, unknown>) =>
  ({ operationToolSet }) as unknown as AgentState;

beforeEach(async () => {
  db = await getTestDB();
  await db.insert(users).values({ id: userId });
  const [connector] = await db
    .insert(userConnectors)
    .values({
      identifier: 'lobe-local-system',
      name: 'Files',
      sourceType: 'custom',
      status: 'connected',
      userId,
    })
    .returning();
  connectorId = connector.id;
  const tool = { crudType: 'read', permission: 'auto', userConnectorId: connectorId, userId };
  await db.insert(userConnectorTools).values([
    { ...tool, metadata: { readOnlyHint: true }, toolName: 'look' },
    { ...tool, metadata: { readOnlyHint: false }, toolName: 'readFile' },
    { ...tool, toolName: 'get_or_create' },
  ]);
});
afterEach(() => db.delete(users));

describe('repeatableTools', () => {
  it('names the built-in calls that only read, and those that start an agent', async () => {
    const tools = await repeatableTools(
      db,
      stateOf({
        manifestMap: {
          'lobe-agent': manifest('lobe-agent', ['callSubAgent', 'createPlan']),
          'lobe-creds': manifest('lobe-creds', ['connectComposioService']),
          'lobe-local-system': manifest('lobe-local-system', ['readFile', 'writeFile']),
        },
      }),
    );

    expect(tools).toEqual([
      { apis: ['callSubAgent'], identifier: 'lobe-agent' },
      { apis: ['readFile'], identifier: 'lobe-local-system' },
    ]);
  });

  it('leaves out the calls that give a mail only once', async () => {
    const mail = manifest('builtin-agent-mail', ['readInbox', 'readMessage', 'waitForMessage']);
    expect(
      await repeatableTools(db, stateOf({ manifestMap: { 'builtin-agent-mail': mail } })),
    ).toEqual([{ apis: ['readMessage'], identifier: 'builtin-agent-mail' }]);
  });

  it('has a browser look again, but not act', async () => {
    const browser = manifest('builtin-browser', ['click', 'readPage', 'navigate', 'snapshot']);

    expect(
      await repeatableTools(db, stateOf({ manifestMap: { 'builtin-browser': browser } })),
    ).toEqual([{ apis: ['readPage', 'snapshot'], identifier: 'builtin-browser' }]);
  });

  it('covers a tool that the run only activates later', async () => {
    const skills = manifest('builtin-skills', ['readReference', 'runCommand']);

    expect(
      await repeatableTools(db, stateOf({ deferredManifestMap: { 'builtin-skills': skills } })),
    ).toEqual([{ apis: ['readReference'], identifier: 'builtin-skills' }]);
  });

  it('takes the word of the server for its own tools, whatever they are called', async () => {
    const connector = { id: connectorId, identifier: 'lobe-local-system' };
    const own = manifest('lobe-local-system', ['look', 'readFile', 'get_or_create'], {
      connector,
      type: 'mcp',
    });

    expect(
      await repeatableTools(db, stateOf({ manifestMap: { 'lobe-local-system': own } })),
    ).toEqual([{ apis: ['look'], identifier: 'lobe-local-system' }]);
  });

  it('does not take a plugin for the built-in tool of the same name', async () => {
    const plugin = manifest('lobe-task', ['listTasks'], { type: 'default' });

    expect(await repeatableTools(db, stateOf({ manifestMap: { 'lobe-task': plugin } }))).toEqual(
      [],
    );
  });
});

describe('REPEATABLE_BUILTIN_APIS', () => {
  it('only names calls that exist', async () => {
    const { builtinTools } = await import('@lobechat/builtin-tools');
    const known = new Map(
      builtinTools.map(({ identifier, manifest }) => [
        identifier,
        manifest.api.map(({ name }) => name),
      ]),
    );
    const unknown = Object.entries(REPEATABLE_BUILTIN_APIS).flatMap(([identifier, names]) =>
      names.filter((name) => !known.get(identifier)?.includes(name)).map((n) => [identifier, n]),
    );

    expect(unknown).toEqual([]);
  });

  it('is known by the type every built-in manifest has', async () => {
    const { builtinTools } = await import('@lobechat/builtin-tools');
    const others = builtinTools.filter(
      ({ identifier, manifest }) =>
        identifier in REPEATABLE_BUILTIN_APIS && manifest.type !== 'builtin',
    );

    expect(others.map(({ identifier }) => identifier)).toEqual([]);
  });
});
