import { describe, expect, it } from 'vitest';

import { createRouteClassifier, createTrpcProcedureReader, ROUTE_GROUPS } from './routeLabel';
import { topLevelRouters } from './trpcRouters';

const TEMPLATES = [
  '/_not-found',
  '/api/agent/[[...route]]',
  '/api/auth/[...all]',
  '/api/version',
  '/f/[id]',
  '/f/share/[shareId]',
  '/mcp',
  '/spa/[variants]/[[...path]]',
  '/trpc/lambda/[trpc]',
  '/webapi/chat/[provider]',
  '/webapi/chat/lobehub',
  '/webapi/models/[provider]',
  '/webapi/models/[provider]/pull',
  '/webapi/user/avatar/[id]/[image]',
];

const TRPC_ROUTERS = { async: ['file'], lambda: ['message', 'topic'] };
const TRPC_LABELS = [
  '/trpc/async/file.*',
  '/trpc/async/*',
  '/trpc/lambda/message.*',
  '/trpc/lambda/topic.*',
  '/trpc/lambda/*',
];

const classify = createRouteClassifier(TEMPLATES, { trpcRouters: TRPC_ROUTERS });

describe('createRouteClassifier', () => {
  it.each([
    ['POST', '/webapi/chat/openai', '/webapi/chat/[provider]'],
    ['POST', '/webapi/chat/lobehub', '/webapi/chat/lobehub'],
    ['GET', '/webapi/models/openai/pull?x=1', '/webapi/models/[provider]/pull'],
    ['GET', '/webapi/user/avatar/u_1/a.png', '/webapi/user/avatar/[id]/[image]'],
    ['GET', '/f/share/abc', '/f/share/[shareId]'],
    ['GET', '/f/abc', '/f/[id]'],
    // tRPC: by top-level router, `*` across routers, `other` for anything not canonical.
    ['GET', '/trpc/lambda/message.list?input=%7B%7D', '/trpc/lambda/message.*'],
    ['POST', '/trpc/lambda/message.list,message.update?batch=1', '/trpc/lambda/message.*'],
    ['GET', '/trpc/lambda/message.list%2Cmessage.get?batch=1', '/trpc/lambda/message.*'],
    ['POST', '/trpc/lambda/message.list,topic.get?batch=1', '/trpc/lambda/*'],
    ['POST', '/trpc/lambda/message.sub.deep', '/trpc/lambda/message.*'],
    ['POST', '/trpc/async/file.parse', '/trpc/async/file.*'],
    ['POST', '/trpc/lambda/file.parse', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/secretRouter.x', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/message.list,evil.x', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/message', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/message.', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/message.list/extra', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/%E0%A4%A', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda', ROUTE_GROUPS.other],
    ['POST', '/trpc/lambda/', ROUTE_GROUPS.other],
    // An endpoint without a router list falls back to the templates.
    ['POST', '/trpc/unknown/message.list', ROUTE_GROUPS.other],
    ['POST', '/api/agent', '/api/agent/[[...route]]'],
    ['POST', '/api/agent/run/step/42', '/api/agent/[[...route]]'],
    ['GET', '/api/auth/get-session', '/api/auth/[...all]'],
    ['GET', '/api/version/', '/api/version'],
    ['GET', '/mcp', '/mcp'],
    ['GET', '/_next/static/chunks/main.js', ROUTE_GROUPS.static],
    ['GET', '/favicon.ico', ROUTE_GROUPS.static],
    ['GET', '/icons/icon-192x192.png', ROUTE_GROUPS.static],
    ['GET', '/', ROUTE_GROUPS.page],
    ['GET', '/chat/agent_123?topic=t', ROUTE_GROUPS.page],
    ['HEAD', '/settings/profile', ROUTE_GROUPS.page],
    ['POST', '/chat', ROUTE_GROUPS.other],
    ['POST', '/webapi/unknown/thing', ROUTE_GROUPS.other],
    // `[[...x]]` needs no segment, `[...x]` needs at least one.
    ['GET', '/api/auth', ROUTE_GROUPS.page],
    // Internal templates such as `/_not-found` are never labels.
    ['GET', '/_not-found', ROUTE_GROUPS.page],
  ])('%s %s → %s', (method, url, route) => {
    expect(classify(method, url)).toBe(route);
  });

  it('only ever returns a template or a fixed group, whatever the path', () => {
    const allowed = new Set<string>([
      ...TEMPLATES.filter((template) => !template.startsWith('/_')),
      ...Object.values(ROUTE_GROUPS),
      ...TRPC_LABELS,
    ]);
    const alphabet = 'abcXYZ019-_.~%/?=&,[]';
    const words = ['message', 'topic', 'file', 'list', 'evil'];
    const methods = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PROPFIND', undefined];
    // A fixed-seed PRNG (mulberry32) keeps the sample identical on every run, so the coverage
    // assertions below cannot fail by chance the way `Math.random()` did.
    let seed = 0x5e_ed_1a_be;
    const random = () => {
      seed = (seed + 0x6d_2b_79_f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    const randomPath = () => {
      const parts = ['webapi', 'chat', 'trpc', 'lambda', 'async', 'api', 'agent', 'f', '_next'];
      // A third start inside a tRPC endpoint, to exercise the procedure parsing.
      let url =
        random() < 0.33 ? `/trpc/${['lambda', 'async', 'mobile'][Math.floor(random() * 3)]}` : '';
      const segments = Math.floor(random() * 7);
      for (let i = 0; i < segments; i += 1) {
        url += '/';
        const roll = random();
        if (roll < 0.4) url += parts[Math.floor(random() * parts.length)];
        else if (roll < 0.6)
          url += Array.from(
            { length: 1 + Math.floor(random() * 3) },
            () =>
              `${words[Math.floor(random() * words.length)]}.${words[Math.floor(random() * words.length)]}`,
          ).join(',');
        else
          for (let j = Math.floor(random() * 12); j > 0; j -= 1)
            url += alphabet[Math.floor(random() * alphabet.length)];
      }
      return url || '/';
    };

    const seen = new Set<string>();
    for (let i = 0; i < 20_000; i += 1) {
      const route = classify(methods[i % methods.length], randomPath());
      expect(allowed).toContain(route);
      seen.add(route);
    }
    expect(seen.size).toBeLessThanOrEqual(allowed.size);
    expect(seen.has('/webapi/chat/[provider]')).toBe(true);
    expect(seen.has('/trpc/lambda/message.*')).toBe(true);
    expect(seen.has('/trpc/lambda/*')).toBe(true);
  });

  it('falls back to the fixed groups without templates', () => {
    const groupsOnly = createRouteClassifier([]);
    expect(groupsOnly('POST', '/webapi/chat/openai')).toBe(ROUTE_GROUPS.other);
    expect(groupsOnly('GET', '/chat')).toBe(ROUTE_GROUPS.page);
    expect(groupsOnly(undefined, undefined)).toBe(ROUTE_GROUPS.page);
  });
});

describe('topLevelRouters', () => {
  it('lists each top-level router of a tRPC router once', () => {
    const router = {
      _def: { procedures: { 'message.list': {}, 'message.update': {}, 'topic.get': {} } },
    };

    expect(topLevelRouters(router)).toEqual(['message', 'topic']);
  });
});

describe('createTrpcProcedureReader', () => {
  const read = createTrpcProcedureReader({ trpcRouters: TRPC_ROUTERS });

  it('lists known procedures of a batch, capped', () => {
    expect(read('/trpc/lambda/message.getMessages?batch=1')).toEqual(['message.getMessages']);
    expect(read('/trpc/lambda/message.a,topic.b,message.c,topic.d,message.e?batch=1')).toEqual([
      'message.a',
      'topic.b',
      'message.c',
      '+2',
    ]);
  });

  it('drops unknown routers, malformed names and non-tRPC paths', () => {
    expect(read('/trpc/lambda/secret.x,message.ok')).toEqual(['message.ok']);
    expect(read('/trpc/lambda/secret.x')).toBeUndefined();
    expect(read('/trpc/lambda/message.%E0%A4%A')).toBeUndefined();
    expect(read('/trpc/unknown/message.a')).toBeUndefined();
    expect(read('/api/agent/run')).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
  });
});
