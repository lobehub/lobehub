import { describe, expect, it, vi } from 'vitest';

import { HostService as AgentRuntimeHostService } from './gen/lobehub/agentruntime/v1/host_pb';
import { HostService, TokenService } from './oidc';
import {
  accessService,
  type AccessTable,
  ANY_SERVICE,
  createCertificateRpcHandler,
  createRpcHandler,
  type RpcRequest,
  rpcService,
} from './server';

/** Every method of the service, for the same callers. */
const allOf = (
  service: { methods: readonly { name: string }[]; typeName: string },
  callers: string[],
): AccessTable =>
  Object.fromEntries(service.methods.map(({ name }) => [`${service.typeName}/${name}`, callers]));

describe('createRpcHandler', () => {
  const resolveAccount = vi.fn(async () => ({ active: true }));
  const answer = createRpcHandler({
    credentials: [
      { name: 'oidc', token: 'secret' },
      { name: 'oidc', token: 'next-secret' },
      { name: 'other', token: 'other-secret' },
    ],
    services: [
      rpcService(HostService, { implementation: { resolveAccount } as never }),
      rpcService(TokenService, { implementation: {} as never }),
    ],
    table: { ...allOf(HostService, ['oidc']), ...allOf(TokenService, ['other']) },
  });
  const call = (path: string, authorization?: string) =>
    answer(
      new Request(`http://main.test${path}`, {
        body: '{"accountId":"a"}',
        headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
        method: 'POST',
      }),
    );
  const path = '/lobehub.oidc.v1.HostService/ResolveAccount';

  it.each(['Bearer secret', 'Bearer next-secret'])('answers a caller with %s', async (token) => {
    const response = await call(path, token);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ active: true });
  });

  it.each([
    [undefined, 401],
    ['Bearer wrong', 401],
    ['secret', 401],
    ['Bearer ', 401],
    // It is known, but this service is not for it.
    ['Bearer other-secret', 403],
  ])('refuses %s without running anything', async (authorization, status) => {
    resolveAccount.mockClear();

    expect((await call(path, authorization)).status).toBe(status);
    expect(resolveAccount).not.toHaveBeenCalled();
  });

  it('does not know other paths', async () => {
    expect((await call('/other', 'Bearer secret')).status).toBe(404);
  });

  it('reads a message of 1 MiB, or as much as the service allows', async () => {
    const onTurnEvent = vi.fn(async () => ({}));
    const both = createRpcHandler({
      credentials: [{ name: 'caller', token: 'secret' }],
      services: [
        rpcService(HostService, { implementation: { resolveAccount } as never }),
        rpcService(AgentRuntimeHostService, {
          implementation: { onTurnEvent } as never,
          options: { readMaxBytes: 4 << 20 },
        }),
      ],
      table: { ...allOf(HostService, ['caller']), ...allOf(AgentRuntimeHostService, ['caller']) },
    });
    const send = (method: string, field: string, size: number) =>
      both(
        new Request(`http://main.test/${method}`, {
          body: JSON.stringify({ [field]: 'x'.repeat(size) }),
          headers: { 'authorization': 'Bearer secret', 'content-type': 'application/json' },
          method: 'POST',
        }),
      );
    const small = 'lobehub.oidc.v1.HostService/ResolveAccount';
    const large = 'lobehub.agentruntime.v1.HostService/OnTurnEvent';

    expect((await send(small, 'accountId', 1000)).status).toBe(200);
    expect((await send(small, 'accountId', 1 << 20)).status).toBe(429);
    expect((await send(large, 'turnId', 1 << 20)).status).toBe(200);
    expect((await send(large, 'turnId', 4 << 20)).status).toBe(429);
  });
});

describe('the access table', () => {
  const RESOLVE_ACCOUNT = 'lobehub.oidc.v1.HostService/ResolveAccount';
  const GET_ACCESS_TABLE = 'lobehub.internal.v1.AccessService/GetAccessTable';
  const resolveAccount = vi.fn(async () => ({ active: true }));
  const table: AccessTable = {
    ...allOf(HostService, []),
    [GET_ACCESS_TABLE]: [ANY_SERVICE],
    [RESOLVE_ACCOUNT]: ['oidc'],
  };
  const create = (lines: AccessTable, onRequest?: (request: RpcRequest) => void) =>
    createCertificateRpcHandler({
      onRequest,
      services: [
        accessService(lines, () => ({
          environment: 'production',
          service: 'lobehub',
          version: '1.2.3',
        })),
        rpcService(HostService, { implementation: { resolveAccount } as never }),
      ],
      table: lines,
    });
  const request = (method: string, headers = {}) =>
    new Request(`https://main.test/${method}`, {
      body: '{}',
      headers: { 'content-type': 'application/json', ...headers },
      method: 'POST',
    });

  it('lets a certificate through to its own methods, whatever the request says', async () => {
    const answer = create(table);
    const status = async (caller: string | undefined, method = RESOLVE_ACCOUNT) =>
      (await answer(request(method, { authorization: 'Bearer secret', caller: 'oidc' }), caller))
        .status;

    expect(await status('oidc')).toBe(200);
    resolveAccount.mockClear();
    expect(await status('market')).toBe(403);
    expect(await status(undefined)).toBe(401);
    expect(await status(undefined, 'other')).toBe(401);
    expect(await status(ANY_SERVICE)).toBe(403);
    expect(resolveAccount).not.toHaveBeenCalled();
    // A line without callers is for nobody, and what every object has is not a line.
    expect(await status('oidc', 'lobehub.oidc.v1.HostService/AuthorizeResource')).toBe(403);
    for (const method of ['other', 'constructor', `${RESOLVE_ACCOUNT}/`, `/${RESOLVE_ACCOUNT}`])
      expect(await status('oidc', method), method).toBe(404);
  });

  it('is shown whole to any service that is known, also one without a line', async () => {
    const answer = create(table);

    const response = await answer(request(GET_ACCESS_TABLE), 'stranger');
    await expect(response.json()).resolves.toEqual({
      environment: 'production',
      rules: [
        { anyService: true, method: GET_ACCESS_TABLE },
        { method: 'lobehub.oidc.v1.HostService/AuthorizeResource' },
        { method: 'lobehub.oidc.v1.HostService/CheckClientAccess' },
        { callers: ['oidc'], method: RESOLVE_ACCOUNT },
      ],
      service: 'lobehub',
      version: '1.2.3',
    });
    expect((await answer(request(GET_ACCESS_TABLE), undefined)).status).toBe(401);
  });

  it('opens no other method to any service', () => {
    expect(() => create({ ...table, [RESOLVE_ACCOUNT]: ['oidc', ANY_SERVICE] })).toThrow(
      `opens ${RESOLVE_ACCOUNT} to any service`,
    );
  });

  it('has a line for every method, and a method for every line', () => {
    const { [RESOLVE_ACCOUNT]: _, ...without } = table;

    expect(() => create(without)).toThrow(RESOLVE_ACCOUNT);
    expect(() => create({ ...table, 'lobehub.oidc.v1.HostService/Gone': [] })).toThrow('Gone');
  });

  it('has lines for paths next to the methods', async () => {
    const line = 'POST /internal/llm/{protocol}';
    const heard: RpcRequest[] = [];
    const handle = vi.fn(async (_: Request, { protocol }: Record<string, string>) =>
      Response.json({ protocol }),
    );
    const services = [rpcService(HostService, { implementation: { resolveAccount } as never })];
    const rules = { ...allOf(HostService, []), [line]: ['agent-runtime'] };
    const answer = createCertificateRpcHandler({
      onRequest: (it) => heard.push(it),
      routes: [{ handle, method: line }],
      services,
      table: rules,
    });

    const response = await answer(request('internal/llm/messages'), 'agent-runtime');
    await expect(response.json()).resolves.toEqual({ protocol: 'messages' });
    handle.mockClear();
    expect((await answer(request('internal/llm/messages'), 'oidc')).status).toBe(403);
    expect((await answer(request('internal/llm/messages'), undefined)).status).toBe(401);
    // The path itself does not become a label.
    expect(heard.map(({ accepted, method }) => [accepted, method])).toEqual([
      [true, line],
      [false, line],
      [false, line],
    ]);
    for (const path of ['internal/llm', 'internal/llm/', 'internal/llm/a/b', '/internal/llm/a'])
      expect((await answer(request(path), 'agent-runtime')).status, path).toBe(404);
    const get = new Request('https://main.test/internal/llm/messages');
    expect((await answer(get, 'agent-runtime')).status).toBe(404);
    expect(handle).not.toHaveBeenCalled();

    expect(() => createCertificateRpcHandler({ services, table: rules })).toThrow(line);
    expect(() =>
      createCertificateRpcHandler({
        routes: [{ handle, method: line }],
        services,
        table: allOf(HostService, []),
      }),
    ).toThrow(line);
  });

  it('tells of every request, and names only methods that have a line', async () => {
    const heard: RpcRequest[] = [];
    const answer = create(table, (it) => heard.push(it));
    await answer(request(RESOLVE_ACCOUNT), 'oidc');
    await answer(request(RESOLVE_ACCOUNT), 'market');
    await answer(request('made-up'), undefined);

    expect(heard).toEqual([
      { accepted: true, caller: 'oidc', method: RESOLVE_ACCOUNT, transport: 'mtls' },
      { accepted: false, caller: 'market', method: RESOLVE_ACCOUNT, transport: 'mtls' },
      { accepted: false, caller: undefined, method: undefined, transport: 'mtls' },
    ]);
  });
});
