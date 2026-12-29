// Records whether LobeHub still lets a run use a device tool, and what its user
// set for the API, for random settings of agents, members, topics and connectors.
// Usage: tsx --tsconfig ../tsconfig.json record-tool-checks.mts <database url> <seed> <count>
import { createRequire } from 'node:module';
import path from 'node:path';

import { openDatabase } from './database.mts';
import { legacy } from './legacy-modules.mts';

const root = path.resolve(import.meta.dirname, '../../..');
const [url, seed, count] = process.argv.slice(2);
Object.assign(process.env, { DATABASE_URL: url, KEY_VAULTS_SECRET: 'x'.repeat(32), NODE_ENV: 'test' });
const load = createRequire(path.join(root, 'packages/database/package.json'));
const { drizzle } = load('drizzle-orm/node-postgres');
const from = legacy(root);
const { getConnectorToolPermission } = from('src/libs/mcp/connectorPermissionCheck.ts');
const { assertCurrentToolDispatch } = from('apps/server/src/services/contextReplay/toolDispatch.ts');

let state = Number(seed);
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p: number) => random() < p;
const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)];
const uuid = () => Math.floor(random() * 2 ** 32).toString(16).padStart(8, '0') + '-0000-4000-8000-' + Math.floor(random() * 2 ** 48).toString(16).padStart(12, '0');

const make = (n: number) => {
  const id = (name: string) => `${name}${n}`;
  const workspace = chance(0.7) ? id('w') : null;
  const owner = () => (chance(0.85) ? 'me' : 'peer');
  // One of the tools was renamed. What is saved can have either name.
  const names = pick([['lobe-local-system'], ['lobe-local-system'], ['builtin-computer-use', 'lobe-computer-use']]);
  const identifier = pick(names);
  const connectors = Array.from({ length: pick([0, 1, 1, 2, 3, 4]) }, () => {
    const home = chance(0.75) ? workspace : null;
    return {
      agent_id: chance(0.15) ? id(pick(['a', 'a', 'b'])) : null, id: uuid(), identifier: chance(0.93) ? pick(names) : 'lobe-browser',
      mcp_connection_type: pick([null, null, null, 'stdio', 'cloud', 'http']), mcp_server_url: chance(0.15) ? 'https://mcp.test' : null,
      metadata: pick([null, null, {}, { mountedByAgentId: id('a') }, { mountedByAgentId: id('b') }, { agentEval: { datasetId: 'd' } }]),
      name: 'c', source_type: 'builtin', status: 'connected', user_id: owner(), visibility: chance(0.4) ? 'private' : 'public', workspace_id: home,
    };
  });
  // Most settings are the ones that the run started with.
  const device = () => pick([undefined, null, 'laptop', 'laptop', 'laptop', 'tower']);
  const target = () => pick([undefined, null, 'auto', 'device', 'device', 'local', 'sandbox', 'none']);
  const agency = () => ({ boundDeviceId: device(), executionTarget: target(), ...(chance(0.4) && { executionTargetSelectionPolicy: pick(['fixed', 'member']) }) });
  const entry = () => {
    const name = pick([pick(names), pick(names), 'lobe-browser', 'other']);
    return chance(0.4) ? name : { identifier: name, mode: pick([undefined, 'pinned', 'auto', 'disabled']) };
  };
  const agents = ['a', 'b'].map((name) => ({
    agency_config: chance(0.85) ? agency() : null, chat_config: pick([null, {}, { toolMode: 'agent' }, { toolMode: 'chat' }, { enableAgentMode: false }, { toolMode: 'custom' }]),
    id: id(name), plugins: chance(0.5) ? Array.from({ length: pick([0, 1, 2]) }, entry) : null, user_id: owner(), visibility: chance(0.7) ? 'private' : 'public', workspace_id: workspace,
  }));
  const pin = device();
  const override = chance(0.6) ? { boundDeviceId: device(), executionTarget: target(), scope: pick([undefined, 'self', 'self']) } : undefined;
  const now = { agentDeviceId: agents[0].agency_config?.boundDeviceId ?? null, executionTarget: agents[0].agency_config?.executionTarget ?? null, topicDeviceId: pin ?? null };
  const binding = chance(0.05) ? undefined : {
    ...now, ...(chance(0.3) && { agentDeviceId: device() ?? null }), ...(chance(0.5) && { executionTarget: target() }), ...(chance(0.3) && { topicDeviceId: device() ?? null }),
  };
  const tables: Record<string, any[]> = {
    workspaces: [{ id: id('w'), name: 'w', primary_owner_id: 'me', slug: id('w') }],
    workspace_members: [{ role: pick(['owner', 'member']), user_id: 'me', workspace_id: id('w') }],
    workspace_user_settings: chance(0.8) ? [{ id: uuid(), preference: { agentDeviceOverrides: { [chance(0.9) ? id('a') : id('b')]: override } }, user_id: chance(0.9) ? 'me' : 'peer', workspace_id: id('w') }] : [],
    agents,
    topics: [{
      agent_id: chance(0.93) ? id('a') : id('b'), id: id('t'), metadata: chance(0.9) ? { boundDeviceId: pin } : null, sender_id: chance(0.05) ? 'peer' : null,
      trigger: pick([null, null, null, null, 'chat', 'channel', 'agent_share', 'bot']), user_id: owner(), workspace_id: workspace,
    }],
    topic_shares: chance(0.3) ? [{ id: id('s'), topic_id: id('t'), user_id: 'me', visibility: pick(['private', 'link']) }] : [],
    user_connectors: connectors,
    user_connector_tools: connectors.flatMap((c) => ['runCommand', 'readFile'].filter(() => chance(0.8)).map((tool_name) => ({
      crud_type: 'read', id: uuid(), metadata: pick([null, null, null, { unavailable: true }, { unavailable: false }]), permission: pick(['disabled', 'disabled', 'needs_approval', 'auto']),
      tool_name, user_connector_id: c.id, user_id: chance(0.93) ? c.user_id : 'peer', workspace_id: chance(0.93) ? c.workspace_id : workspace,
    }))),
  };
  return { binding, identifier, scope: { agentId: id('a'), topicId: id('t'), userId: 'me', ...(workspace && { workspaceId: workspace }) }, tables };
};

const main = async () => {
  const { client, close } = await openDatabase(url);
  try {
    await client.query(`INSERT INTO users (id) VALUES ('me'), ('peer')`);
    const db = drizzle(client, { schema: from('packages/database/src/schemas/index.ts') });
    for (let n = 0; n < Number(count); n++) {
      const { binding, identifier, scope, tables } = make(n);
      // The personal ones count for every case.
      await client.query('DELETE FROM user_connectors');
      for (const [table, rows] of Object.entries(tables)) {
        if (!rows.length) continue;
        const columns = Object.keys(rows[0]).map((c) => `"${c}"`).join(', ');
        await client.query(`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1)`, [JSON.stringify(rows)]);
      }
      const permission = await getConnectorToolPermission(db, 'me', identifier, 'runCommand', scope.workspaceId, scope);
      const refusal = await assertCurrentToolDispatch({
        ...scope, apiName: 'runCommand', db, expectedBinding: binding, expectedDeviceId: 'laptop', identifier,
      }).then(() => undefined, (error: any) => error.reason ?? String(error.message));
      console.log(JSON.stringify({ binding, identifier, permission, refusal, scope, tables }));
    }
  } finally {
    await close();
  }
  process.exit(0);
};
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
