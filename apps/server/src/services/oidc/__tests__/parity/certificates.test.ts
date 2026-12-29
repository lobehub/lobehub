// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { Browser } from './browser';
import { codeOf, redeem, refresh, signIn, tokensOf } from './flows';
import { type Services, startServices } from './services';

const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;

/** Neither has a token of the other. What they answer is compared by the tests beside this one. */
describe.skipIf(!serverUrl)('two services that know each other by certificates', () => {
  let running: Services;

  beforeAll(async () => {
    running = await startServices(serverUrl!, 'certificates', {}, { certificates: true });
    await running.database.reset();
  }, 180_000);

  afterAll(async () => {
    await running?.stop();
  }, 180_000);

  it('sign users in, renew their tokens and issue internal ones', async () => {
    const { main } = running;
    await main.ready();

    // The Go service asks the main one who the user is.
    const browser = new Browser(() => main.origin, 'user_a', []);
    const code = codeOf(await signIn(browser, { prompt: 'consent' }));
    const first = tokensOf(await redeem(browser, code));
    const next = tokensOf(await refresh(browser, first.refresh_token));
    await expect(main.loginTokens.validateOIDCJWT(next.access_token)).resolves.toMatchObject({
      userId: 'user_a',
    });
    await expect(
      main.issueToken('device-exec', {
        claims: { device_id: 'device-1' },
        expires: '5m',
        subject: 'user_a',
      }),
    ).resolves.toBeTruthy();
    const { pathname } = new URL('/.well-known/oauth-protected-resource/api/v1', main.origin);
    expect((await browser.send(pathname)).status).toBe(200);
    expect((await browser.send('/oauth/connector/client-metadata.json')).status).toBe(200);
  }, 60_000);

  it('and the main one is not ready while the other is gone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await running.go.stop();
    const ready = vi.fn();
    void running.main.ready().then(ready);

    await vi.waitFor(() => expect(error.mock.calls.join()).toContain('cannot pass requests on'));
    expect(ready).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
