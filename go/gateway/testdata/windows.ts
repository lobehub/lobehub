import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const app = process.cwd();
const gateway = '/packages/agent-gateway-client/src/mux/GatewayMuxClient.ts';
const path = app + '/src/store/chat/slices/agentRun/actions/transports/gateway/';
const { GatewayMuxClient } = await import(app + gateway);
const { issueLoopGatewayTicket } = await import(
  app + '/apps/server/src/modules/AgentLoop/configuration.ts'
);
const { LoopSubscription } = await import(path + 'loopSubscription.ts');
const { bindBrowserActions } = await import(path + 'loopBrowserActions.ts');
const old = process.env.LEGACY_ROOT
  ? (await import(process.env.LEGACY_ROOT + gateway)).GatewayMuxClient
  : GatewayMuxClient;

const operationId = process.env.TEST_OP!;
const count = Number(process.env.TEST_WINDOWS);
// The mux detaches its own callbacks on disconnect. Observe the underlying
// browser close handshake independently, including the dropped window.
const live = new Set<WebSocket>();
const legacy = new Set<WebSocket>();
const native = WebSocket;
let cleanCloses = 0;
globalThis.WebSocket = new Proxy(native, {
  construct(ctor, args) {
    const socket = Reflect.construct(ctor, args) as WebSocket;
    const ticket = new URL(String(args[0])).searchParams.get('token');
    const sockets = ticket && ticket === process.env.LEGACY_TICKET ? legacy : live;
    sockets.add(socket);
    socket.addEventListener(
      'close',
      (event) => {
        sockets.delete(socket);
        if (sockets === live && event.code === 1000) cleanCloses++;
      },
      { once: true },
    );
    return socket;
  },
});
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const wait = async (reason: string, check: () => boolean) => {
  const until = Date.now() + 7000;
  while (!check()) {
    if (Date.now() > until) throw new Error('window barrier timed out: ' + reason);
    await Bun.sleep(5);
  }
};
const deployment = {
  LOOP_ENABLED_USERS: ['owner', 'member'],
  LOOP_GATEWAY_JWT_SECRET: process.env.TEST_KEY,
};
const create = (kind: string) => {
  const Ctor = kind.startsWith('legacy') ? old : GatewayMuxClient;
  return new Ctor({
    autoReconnect: false,
    gatewayUrl: process.env.TEST_URL,
    getToken: () =>
      kind === 'legacyAuth'
        ? Promise.resolve(process.env.LEGACY_TICKET)
        : kind === 'workspace'
          ? issueLoopGatewayTicket('member', deployment, { operationId, scope: 'workspace' })
          : issueLoopGatewayTicket('owner', deployment),
  });
};

// The simulated snapshot and claim service is shared by all windows. The
// subscription, projection, claim consumer and both mux implementations
// are loaded from product source. No application DB is needed by this test.
const base = {
  epoch: 1,
  generation: 1,
  historyRev: 18,
  messageId: 'm',
  operationId,
  pendingActions: [],
  scope: 'owner',
  status: 'running',
  text: '',
  turnId: operationId,
  viewSeq: 0,
};
let snapshot: any = base;
let claims = 0;
let effects = 0;
let receipts = 0;
let approved: any;
let second: any;
const claim = async (id, request) => {
  assert.equal(id, 'first');
  assert.equal(request.version, 18);
  if (++claims !== 1) return { alreadyDispatched: true };
  return {
    browserTool: {
      topicId: 'topic',
      callId: 'reused',
      identifier: 'builtin',
      apiName: 'preview',
      arguments: '{}',
    },
    dispatchId: 'only',
    expiresAtMs: Date.now() + 30000,
    grant: 'local-only',
  };
};
const receipt = async (id, result) => {
  assert.equal(id, 'first');
  assert.equal(result.dispatchId, 'only');
  assert.equal(result.status, 'completed');
  receipts++;
};
const execute = async (tool, context) => {
  assert.equal(tool.toolCallId, 'reused');
  effects++;
  context.onResult({ toolCallId: 'reused', success: true, content: '' });
};

function open(kind: 'owner' | 'workspace' | 'legacy' | 'legacyAuth') {
  const mux = create(kind);
  const state = {
    ready: false,
    ended: false,
    views: 0,
    repairs: 0,
    ownerEvents: 0,
    progress: 0,
    prematureEnds: 0,
    bad: false,
  };
  const view = async () => {
    state.views++;
    return structuredClone(kind === 'workspace' ? { ...base, scope: 'workspace' } : snapshot);
  };
  const stream = new LoopSubscription(
    operationId,
    'topic',
    (event) => {
      if (event.type === 'tool_execute' || event.type === 'llm_execute') state.bad = true;
      if (event.type === 'tool_end') state.prematureEnds++;
    },
    { view, claim, receipt },
  );
  if (kind === 'owner') bindBrowserActions(stream, execute, 'local-op', false);
  const op = mux.subscribe(operationId);
  op.on('connected', stream.connected);
  op.on('auth_failed', () => {
    state.bad = true;
  });
  op.on('agent_event', (event) => {
    if (kind === 'legacyAuth') state.bad = true;
    if (kind === 'workspace') {
      if (
        event.type === 'loop_view'
          ? event.data.scope !== 'workspace'
          : event.type !== 'agent_runtime_end'
      )
        state.bad = true;
      if (JSON.stringify(event).includes('private-input')) state.bad = true;
    } else {
      state.ownerEvents++;
      if (event.type === 'tool_progress') state.progress++;
      if (event.type === 'loop_view' && event.data.kind === 'action.updated') {
        if (event.data.viewSeq === 1) approved = event.data.payload;
        if (event.data.viewSeq === 4) second = event.data.payload;
      }
    }
    if (kind === 'owner' || kind === 'workspace') stream.accept(event);
  });
  op.on('resume_complete', ({ gap }) => {
    if (gap) {
      state.repairs++;
      stream.refresh();
    }
    state.ready = true;
  });
  op.on('session_complete', () => {
    state.ended = true;
  });
  return { mux, op, state, stream, current: stream.getSnapshot };
}

const owners = Array.from({ length: count }, () => open('owner'));
const member = open('workspace');
const compat = open('legacy');
const legacyAuth = process.env.LEGACY_TICKET ? open('legacyAuth') : undefined;
const active = [...owners, member, compat];
const all = legacyAuth ? [...active, legacyAuth] : active;
await wait(
  'subscribe',
  () => all.every((w) => w.state.ready) && owners.every((w) => !!w.current()),
);
console.log('ready');

await wait('proposal', () => owners.every((w) => w.current()?.viewSeq === 1));
snapshot = { ...base, viewSeq: 1, pendingActions: [approved] };
for (const w of owners) {
  w.stream.accept({ operationId, type: 'tool_execute', data: {} });
  w.stream.accept({ operationId, type: 'llm_execute', data: {} });
}
assert.equal(claims, 0);
await Promise.all(owners.map((w) => w.stream.executeHere('first')));
await Promise.all(owners.map((w) => w.stream.executeHere('first')));
assert.deepEqual([claims, effects, receipts], [count, 1, 1]);
console.log('claimed');

await wait('progress', () =>
  owners.every((w) => w.current()?.viewSeq === 4 && w.state.prematureEnds === 1),
);
for (const w of owners) {
  assert.equal(w.current().progress?.get('first'), 'nine');
  assert.deepEqual(
    w.current().pendingActions.map((a) => a.status),
    ['approved', 'claimed'],
  );
}
const offline = owners[count - 1];
assert.equal(live.size, count + 2);
const droppedAt = performance.now();
offline.mux.disconnect();
await wait('offline window closed', () => live.size === count + 1);
const offlineCloseMs = Math.round(performance.now() - droppedAt);
assert.equal(offline.op.active, true);
console.log('away');
assert.equal((await lines.next()).value, 'resume');
const cards = [
  { ...approved, status: 'completed', version: 19, result: { success: true, content: '' } },
  { ...second, status: 'failed', version: 2, result: { success: false, content: 'failed' } },
];
snapshot = { ...base, viewSeq: 7, historyRev: 19, pendingActions: cards };
await offline.mux.connect();
await wait(
  'active gap',
  () => offline.state.repairs > 0 && owners.every((w) => w.current()?.viewSeq === 7),
);
await wait(
  'other subscribers',
  () => member.current()?.historyRev === 19 && compat.state.progress === 48,
);
assert.equal(offline.state.repairs, 1);
assert.equal(member.current().pendingActions.length, 0);
for (const w of owners) {
  assert.deepEqual(w.current().pendingActions, cards);
  if (w !== offline) assert.equal(w.state.progress, 48);
}
console.log('rejoined');
await wait('late progress', () => owners.every((w) => w.current()?.viewSeq === 8));
for (const w of owners) assert.equal(w.current().progress?.has('first') ?? false, false);
const reads = owners.map((w) => w.state.views);
snapshot = { ...snapshot, viewSeq: 9, status: 'waiting' };
console.log('committed');
await wait('wrong base', () => owners.every((w) => w.current()?.viewSeq === 9));
for (const [i, w] of owners.entries()) {
  assert.equal(w.current().status, 'waiting');
  assert.equal(w.state.views, reads[i] + 1);
}
console.log('repaired');
await wait('terminal', () => active.every((w) => w.state.ended));
assert.ok(!all.some((w) => w.state.bad));
assert.ok(!legacyAuth?.state.ended);
assert.deepEqual([claims, effects, receipts], [count, 1, 1]);
const closedAt = performance.now();
for (const w of all) {
  w.stream.dispose();
  w.mux.disconnect();
}
await wait('Loop WebSocket close', () => live.size === 0);
const closeMs = Math.round(performance.now() - closedAt);
assert.equal(cleanCloses, count + 3);
// Only the control socket authenticated with the legacy ticket goes to
// the unrelated old gateway. Leave that deployment's close semantics alone.
for (const socket of legacy)
  if ('terminate' in socket && typeof socket.terminate === 'function') socket.terminate();
globalThis.WebSocket = native;
const fresh = new LoopSubscription(operationId, 'topic', () => {}, {
  view: async () => structuredClone(snapshot),
});
bindBrowserActions(fresh, execute, 'reopen', true);
fresh.refresh();
await wait('fresh read', () => !!fresh.getSnapshot());
assert.deepEqual(fresh.getSnapshot().pendingActions, cards);
assert.equal(effects, 1);
fresh.dispose();
console.log(
  JSON.stringify({
    count,
    claims,
    effects,
    receipts,
    cleanCloses,
    offlineCloseMs,
    closeMs,
    gap: offline.state.repairs,
    partialReplay: offline.state.progress,
    views: owners.map((w) => w.state.views),
    observerViews: member.state.views,
    legacyClient: !!process.env.LEGACY_ROOT,
    legacyIsolation: !!legacyAuth,
  }),
);
input.close();
