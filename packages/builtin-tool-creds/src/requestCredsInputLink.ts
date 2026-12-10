import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import type { RequestCredsInputLinkParams, RequestCredsInputLinkState } from './types';

/** SPA page that opens a pending credential request (`?token=`). */
export const CREDS_INPUT_LINK_PATH = '/creds-request';

/**
 * How long a link opens the form. Long enough for someone to switch from the
 * chat app to a browser and sign in, short enough that a link forwarded or
 * left in a chat history stops working soon.
 */
export const CREDS_INPUT_LINK_TTL_SECONDS = 60 * 60;

export const buildCredsInputLinkUrl = (appUrl: string, token: string) =>
  `${appUrl.replace(/\/+$/, '')}${CREDS_INPUT_LINK_PATH}?token=${encodeURIComponent(token)}`;

/**
 * Tool result of `requestCredsInputLink`. Built from the request arguments and
 * the link alone, so it cannot carry a secret: the values are typed on the page.
 */
export const buildRequestCredsInputLinkResult = (
  args: Pick<RequestCredsInputLinkParams, 'key' | 'name'>,
  link: { expiresAt: number; url: string },
): BuiltinServerRuntimeOutput => {
  const state: RequestCredsInputLinkState = {
    expiresAt: link.expiresAt,
    key: args.key,
    url: link.url,
  };
  const minutes = Math.max(1, Math.round((link.expiresAt - Date.now()) / 60_000));

  return {
    content: [
      `Secure form link for "${args.name || args.key}" (key "${args.key}"): ${link.url}`,
      `Send this link to the person in this conversation as is. They open it in a browser, sign in to LobeHub, and enter the values; the form saves them encrypted and you never see them. The link expires in about ${minutes} minutes and only works for the account this agent runs for (or, in a workspace, a member allowed to manage its credentials).`,
      `The credential is not saved yet. Ask the person to reply here once they have submitted the form; it is then listed in your available credentials under key "${args.key}" on a later turn. Never ask for the secret in the chat, and do not request another link unless this one expired or they ask for it.`,
    ].join('\n\n'),
    state,
    success: true,
  };
};
