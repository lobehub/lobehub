import type { BuiltinToolManifest } from '@lobechat/types';
import type { JSONSchema7 } from 'json-schema';

import { systemPrompt } from './systemRole';
import { CredsApiName, LOBEHUB_OAUTH_PROVIDER_IDS, LOBEHUB_OAUTH_PROVIDER_LIST } from './types';

export const CredsIdentifier = 'lobe-creds';

/** What the secure form asks for; shared by the in-app form and its link. */
const credsInputParameters = {
  additionalProperties: false,
  properties: {
    description: {
      description: 'Optional description explaining what this credential is used for',
      type: 'string',
    },
    fieldNames: {
      description:
        'Names of the values the user should fill in. For kv-env, the environment variable names (e.g., ["OPENAI_API_KEY"]); for kv-header, the header names (e.g., ["Authorization"]).',
      items: {
        pattern: '^[A-Za-z_][A-Za-z0-9_-]*$',
        type: 'string',
      },
      maxItems: 10,
      minItems: 1,
      type: 'array',
      uniqueItems: true,
    },
    key: {
      description:
        'Unique identifier key for the credential (e.g., "openai", "github-token"). Use lowercase with hyphens.',
      pattern: '^[a-z][a-z0-9-]*$',
      type: 'string',
    },
    name: {
      description: 'Human-readable display name for the credential',
      type: 'string',
    },
    type: {
      description: 'The type of credential being saved',
      enum: ['kv-env', 'kv-header'],
      type: 'string',
    },
  },
  required: ['key', 'name', 'type', 'fieldNames'],
  type: 'object',
} satisfies JSONSchema7;

export const CredsManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        'Check whether a saved environment credential can be used on the selected managed cloud computer. Reads only metadata and returns a reference for approval. Use this alone for availability questions.',
      name: CredsApiName.checkDeviceCredential,
      parameters: {
        additionalProperties: false,
        properties: { key: { type: 'string' } },
        required: ['key'],
        type: 'object',
      },
    },
    {
      description:
        'Allow commands in this run to use one credential on the selected managed cloud computer. Pass the exact reference from checkDeviceCredential. The user is asked to approve unless their approval settings already allow it. Approval does not run a command.',
      // `required`, not `always`: the grant follows the user's approval mode, so
      // an auto-approve run is not parked on a card. The server tool decides which
      // unattended runs it covers; being let through by the gate is not enough.
      humanIntervention: 'required',
      name: CredsApiName.authorizeDeviceCredential,
      parameters: {
        additionalProperties: false,
        properties: {
          credentialId: { type: 'integer' },
          deviceId: { type: 'string' },
          key: { type: 'string' },
          workspaceId: { type: ['string', 'null'] },
        },
        required: ['credentialId', 'deviceId', 'key', 'workspaceId'],
        type: 'object',
      },
    },
    {
      description:
        'Connect a Composio integration service via OAuth. Use this to authorize access to third-party services managed by the Composio platform (e.g., Gmail, Google Calendar, Slack). Check the available Composio services in the credentials context before calling this.',
      name: CredsApiName.connectComposioService,
      parameters: {
        additionalProperties: false,
        properties: {
          service: {
            description:
              'The Composio service identifier to connect (e.g., "gmail", "google-calendar"). See the available Composio services list in the credentials context.',
            type: 'string',
          },
        },
        required: ['service'],
        type: 'object',
      } satisfies JSONSchema7,
    },
    {
      description: `Initiate OAuth connection flow for a LobeHub Skill provider (e.g., GitHub, Linear, Microsoft Outlook, Notion, Twitter/X). Returns an authorization URL that the user must click to authorize. After authorization, the credential will be automatically saved.`,
      name: CredsApiName.initiateOAuthConnect,
      parameters: {
        additionalProperties: false,
        properties: {
          provider: {
            description: `The OAuth provider ID. Available providers: ${LOBEHUB_OAUTH_PROVIDER_LIST}`,
            enum: [...LOBEHUB_OAUTH_PROVIDER_IDS],
            type: 'string',
          },
        },
        required: ['provider'],
        type: 'object',
      } satisfies JSONSchema7,
    },
    {
      description:
        'Inject credentials into the cloud sandbox environment as environment variables. Only useful when the sandbox is reachable this run — check "Cloud sandbox reachable for credential injection" in the session context before calling this. A routed device does not by itself rule this out: in auto mode the cloud sandbox stays reachable alongside a routed device, so the session-context value is the source of truth, not device-routing status alone.',
      name: CredsApiName.injectCredsToSandbox,
      parameters: {
        additionalProperties: false,
        properties: {
          keys: {
            description: 'Array of credential keys to inject into the sandbox',
            items: {
              type: 'string',
            },
            type: 'array',
          },
        },
        required: ['keys'],
        type: 'object',
      } satisfies JSONSchema7,
    },
    {
      description:
        'Ask the user to enter a credential in a secure form, then store it encrypted. You only name the credential and its fields; the user types the values into the form, which saves them directly. The values never appear in this conversation, so never ask the user to paste a secret into the chat. Reusing an existing key lets the user update that credential.',
      humanIntervention: 'always',
      name: CredsApiName.requestCredsInput,
      parameters: credsInputParameters,
    },
    {
      description:
        'Get a link to a secure LobeHub form for a credential, for a run nobody can answer in-app (an IM bot, a scheduled task). Send the link to the person: they open it, sign in to LobeHub, and type the values into an encrypted form that saves them directly. You never see the values, so never ask for a secret in the chat. The link expires after an hour. The credential can be used once they have submitted: ask them to reply when done, then check the available credentials.',
      name: CredsApiName.requestCredsInputLink,
      parameters: credsInputParameters,
      unattendedOnly: true,
    },
  ],
  identifier: CredsIdentifier,
  meta: {
    avatar: '🔐',
    description:
      'Activate first to connect a third-party account, manage API keys or tokens, or run code that needs secrets. Collect secrets securely through this tool. Never ask users to paste them into chat.',
    title: 'Credentials',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
