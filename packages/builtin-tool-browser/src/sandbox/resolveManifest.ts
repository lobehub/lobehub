import type { BuiltinManifestResolver, BuiltinToolManifest } from '@lobechat/types';

import { BrowserManifest } from '../manifest';
import { BrowserApiName } from '../types';
import { sandboxSystemPrompt } from './systemRole';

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

const SandboxBrowserManifest: BuiltinToolManifest = {
  ...BrowserManifest,
  api: pageApis,
  executors: ['server'],
  meta: {
    ...BrowserManifest.meta,
    // All a model reads before it activates the tool, so this decides whether it is used at all.
    description:
      'Drive a browser on the cloud computer of this conversation; it needs no device of the user. Navigate, inspect pages via accessibility snapshots, click, fill forms, and capture screenshots. To only read or search public pages, use web browsing instead.',
  },
  systemRole: sandboxSystemPrompt,
};

/**
 * With a device the browser is the device's. A run without one uses the browser of the
 * conversation's sandbox, which has no tabs, no user watching, and none of their sign-ins.
 */
export const resolveBrowserManifest: BuiltinManifestResolver = ({ executionEnv }) =>
  executionEnv === 'sandbox' || executionEnv === 'device-unrouted'
    ? SandboxBrowserManifest
    : BrowserManifest;
