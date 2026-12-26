// @vitest-environment node
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { Browser } from './browser';
import { insertApp, interactionOf } from './flows';
import { type MainService, startMainService } from './mainService';
import { APP_URL, type Services, startServices } from './services';

const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;
const MCP_URL = `${APP_URL}/mcp`;
const REDIRECT = 'https://app.test/callback';

/** The official MCP client finds out where to sign in, signs in and lists the tools. */
describe.skipIf(!serverUrl).each(['Go', 'Node'])('signing in to /mcp with %s', (issuedBy) => {
  let running: Services;
  let main: MainService;

  beforeAll(async () => {
    running = await startServices(serverUrl!, `mcp_${issuedBy.toLowerCase()}`);
    main =
      issuedBy === 'Go' ? running.main : await startMainService(running.database.db, running.env);
    await running.database.reset();
    await insertApp(running.database.pool);

    // Loaded now, with the settings of this service.
    const { mcpApp } = await import('@lobechat/openapi');
    const network = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname, search } = new URL(request.url);
      if (origin !== APP_URL) return network(request);
      if (pathname === '/mcp') return mcpApp.fetch(request);
      return network(new Request(main.origin + pathname + search, request));
    });
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (main !== running?.main) await main?.close();
    await running?.stop();
  }, 180_000);

  /** What the user does in the browser. Returns the answer for the client and the scopes shown. */
  const signIn = async (link: URL) => {
    const browser = new Browser(() => main.origin, 'user_a', []);
    let shown: string[] = [];
    let to = link;
    while (to.origin !== 'https://app.test') {
      let page = await browser.send(to.href);
      const uid = interactionOf(page);
      if (uid) {
        const { body } = await browser.send(`/oidc/interaction/${uid}`);
        shown = (body as { scopes: string[] }).scopes;
        page = await browser.send('/oidc/consent', { form: { consent: 'accept', uid } });
      }
      if (!page.headers.location) throw new Error(`${page.request}: ${JSON.stringify(page.body)}`);
      to = new URL(page.headers.location, to);
    }
    return { answer: to.searchParams, shown };
  };

  it('works for a registered app and opens nothing else', async () => {
    const saved: { link?: URL; tokens?: any; verifier?: string } = {};
    const open = () =>
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        authProvider: {
          clientInformation: () => ({ client_id: 'lca_app' }),
          clientMetadata: { redirect_uris: [REDIRECT] },
          codeVerifier: () => saved.verifier!,
          redirectToAuthorization: (link) => void (saved.link = link),
          redirectUrl: REDIRECT,
          saveCodeVerifier: (verifier) => void (saved.verifier = verifier),
          saveTokens: (tokens) => void (saved.tokens = tokens),
          tokens: () => saved.tokens,
        },
      });
    const info = { name: 'test', version: '1.0.0' };
    const first = open();
    await expect(new Client(info).connect(first)).rejects.toThrow(UnauthorizedError);
    expect(saved.link!.searchParams.get('resource')).toBe(MCP_URL);

    const { answer, shown } = await signIn(saved.link!);
    expect(shown).toContain('mcp');
    await first.finishAuth(answer);
    const token: string = saved.tokens.access_token;
    expect(decodeJwt(token)).toMatchObject({ aud: MCP_URL, iss: `${APP_URL}/oidc` });

    const mcp = new Client(info);
    await mcp.connect(open());
    const { tools } = await mcp.listTools();
    expect(tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['list_agents', 'run_agent', 'upload_file']),
    );
    const { isError } = await mcp.callTool({ arguments: {}, name: 'list_agents' });
    expect(isError).toBeFalsy();
    await mcp.close();

    // The token opens nothing else: not the REST API, and not tRPC, which names no path.
    const { validateOIDCJWT } = main.loginTokens;
    const anyScope = { allowScopedTokens: true };
    await expect(validateOIDCJWT(token, { ...anyScope, pathname: '/mcp' })).resolves.toBeTruthy();
    for (const pathname of ['/api/v1/users', undefined])
      await expect(validateOIDCJWT(token, { ...anyScope, pathname })).rejects.toThrow(
        'issued for another resource',
      );
  }, 60_000);
});
