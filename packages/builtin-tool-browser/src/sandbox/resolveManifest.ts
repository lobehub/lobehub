import type { BuiltinManifestResolver, BuiltinToolManifest } from '@lobechat/types';

import { BrowserManifest } from '../manifest';
import { BrowserApiName, BrowserSignInApiName } from '../types';
import { buildSandboxSystemPrompt } from './systemRole';

/** The sandbox's browser has one page per conversation. */
const TAB_APIS = new Set<string>([
  BrowserApiName.closeTab,
  BrowserApiName.listTabs,
  BrowserApiName.switchTab,
]);
const TAB_PARAMETERS = new Set(['newTab', 'tabId']);

const pageApis: BuiltinToolManifest['api'] = BrowserManifest.api
  .filter(({ name }) => !TAB_APIS.has(name))
  .map((api) => ({
    ...api,
    ...(api.name === BrowserApiName.navigate && { description: 'Open a URL in the browser.' }),
    parameters: {
      ...api.parameters,
      properties: Object.fromEntries(
        Object.entries(api.parameters.properties ?? {}).filter(([key]) => !TAB_PARAMETERS.has(key)),
      ),
    },
  }));

const signInApis: BuiltinToolManifest['api'] = [
  {
    description:
      'Ask the user to sign in to a site, or to pass a human check, in a window of the browser they control. The sign-in is kept for later conversations. The user must act on every call.',
    humanIntervention: 'always',
    name: BrowserSignInApiName.signIn,
    parameters: {
      additionalProperties: false,
      properties: {
        reason: {
          description:
            "What the user should do there and why, one short sentence in the user's language.",
          type: 'string',
        },
        url: {
          description: 'Absolute URL of the page that asks for the sign-in (http/https).',
          type: 'string',
        },
      },
      required: ['url', 'reason'],
      type: 'object',
    },
  },
  {
    description: 'Delete every sign-in saved for this browser. Only when the user asks for it.',
    humanIntervention: 'required',
    name: BrowserSignInApiName.forgetSignIns,
    parameters: { additionalProperties: false, properties: {}, type: 'object' },
  },
];

const buildSandboxManifest = (signIn: boolean): BuiltinToolManifest => ({
  ...BrowserManifest,
  api: signIn ? [...pageApis, ...signInApis] : pageApis,
  executors: ['server'],
  meta: {
    ...BrowserManifest.meta,
    // All a model reads before it activates the tool, so this decides whether it is used at all.
    description: `Drive a browser on the cloud computer of this conversation; it needs no device of the user. Navigate, inspect pages via accessibility snapshots, click, fill forms, and capture screenshots.${
      signIn ? ' The user can sign in to a site for it when a task needs their account.' : ''
    } To only read or search public pages, use web browsing instead.`,
  },
  systemRole: buildSandboxSystemPrompt(signIn),
});

/**
 * With a device the browser is the device's. A run without one uses the browser of the
 * conversation's sandbox, which has no tabs, no user watching, and other sign-ins.
 */
export const resolveBrowserManifest: BuiltinManifestResolver = ({ browserSignIn, executionEnv }) =>
  executionEnv === 'sandbox' || executionEnv === 'device-unrouted'
    ? buildSandboxManifest(!!browserSignIn)
    : BrowserManifest;
