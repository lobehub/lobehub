import { Browser, type Exchange } from './browser';
import { authorizeUrl, codeOf, interactionOf, tokensOf, VERIFIER } from './flows';
import { APP_URL, DIRECT_URL, type Services } from './services';

/**
 * Someone who signs in to a client on the service's own domain. The browser keeps the cookies of
 * the two domains apart. `client` is what every request of the client says.
 */
export const openPerson = (
  { go, main }: Services,
  userId: string | undefined,
  client: { client_id: string; redirect_uri: string },
) => {
  const web = new Browser(() => main.origin, userId, []);
  const direct = new Browser(() => go.publicOrigin, undefined, []);

  /** Follows redirects until a page has to be answered or the client gets its answer. */
  const goOn = async (first: Exchange): Promise<Exchange> => {
    const to = new URL(first.headers.location ?? '', APP_URL);
    if (to.origin === DIRECT_URL) return goOn(await direct.follow(first));
    const silent = /^\/oidc\/[\w-]+-sign-in\//.test(to.pathname);
    return to.origin === APP_URL && silent ? goOn(await web.follow(first)) : first;
  };
  const authorize = async (changes: Record<string, string | undefined> = {}) =>
    goOn(await direct.send(authorizeUrl({ ...client, ...changes }).replace('/oidc', '')));
  const answer = async (page: Exchange, consent = 'accept') => {
    const uid = interactionOf(page);
    if (!uid) throw new Error(`not a page: ${page.headers.location}`);
    return goOn(await web.send('/oidc/consent', { form: { consent, uid } }));
  };
  const redeem = (code: string, changes: Record<string, string> = {}) =>
    direct.send('/token', {
      form: {
        ...client,
        code,
        code_verifier: VERIFIER,
        grant_type: 'authorization_code',
        ...changes,
      },
    });

  return {
    answer,
    authorize,
    direct,
    goOn,
    redeem,
    signIn: async (changes?: Record<string, string>) => {
      let end = await authorize(changes);
      while (interactionOf(end)) end = await answer(end);
      return { end, tokens: tokensOf(await redeem(codeOf(end))) };
    },
    web,
  };
};

export type Person = ReturnType<typeof openPerson>;
