import type { BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { WebhookApiName, WebhookIdentifier } from './types';

const webhookId = {
  description:
    "Id of one of this agent's custom webhooks, from listWebhooks (webhooks[].id) or createWebhook (webhook.id). Not an MCP Events subscription id.",
  type: 'string',
} as const;

const settings = {
  autoApprove: {
    description:
      'true automatically approves required tools, so anyone holding the key can make the agent act. Enable only when the user asks.',
    type: 'boolean',
  },
  deliverTo: {
    description:
      "Where each run's answer is posted. 'thread' posts to the current Thread, 'channel' posts to the current Channel's main timeline or to the Agent's direct Channel from an ordinary topic, and 'topic' keeps the result in the run's Topic.",
    enum: ['topic', 'channel', 'thread'],
    type: 'string',
  },
  instructions: {
    description:
      "Self-contained, independently executable task for each call. The run happens later while the user is absent and receives the caller's request as input; include the goal, context and when it is done.",
    type: 'string',
  },
  name: {
    description:
      'Display name people recognize the webhook by, e.g. the system that calls it; it can be renamed any time. On create, the fixed identifier is made from it (lowercase words joined by dashes, `webhook` when it has none) and never changes afterwards.',
    type: 'string',
  },
  topicMode: {
    description:
      "'new' (default) runs each call in a new topic; 'reuse' continues one shared topic so calls see each other's history.",
    enum: ['new', 'reuse'],
    type: 'string',
  },
} as const;

export const WebhookManifest: BuiltinToolManifest = {
  identifier: WebhookIdentifier,
  type: 'builtin',
  systemRole: systemPrompt,
  meta: {
    avatar: '🪝',
    title: 'Webhooks',
    description:
      "Manage this agent's custom webhooks: create a URL other systems call to run the agent, change, test, pause or delete it, and read its calls.",
  },
  api: [
    {
      name: WebhookApiName.listWebhooks,
      humanIntervention: 'never',
      description:
        "List this agent's custom webhooks with status, URL, settings, display name and fixed identifier. Never includes keys or MCP Events subscriptions.",
      parameters: { type: 'object', properties: {} },
    },
    {
      name: WebhookApiName.createWebhook,
      humanIntervention: 'required',
      description:
        'Create a custom webhook for this agent and return its fixed URL. Every call runs the agent and uses credits. The key is not returned: the user generates it from the result card.',
      parameters: {
        type: 'object',
        properties: {
          ...settings,
          deliverTo: {
            ...settings.deliverTo,
            description: `${settings.deliverTo.description} Omit to use the current Channel or Thread, or the direct Channel from an ordinary topic when available.`,
          },
        },
      },
    },
    {
      name: WebhookApiName.updateWebhook,
      humanIntervention: 'required',
      description:
        'Change a custom webhook of this agent: display name, instructions, topic mode, auto-approve, pause or resume, or where its answers are posted. Only the fields given change. Renaming never changes its identifier.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: {
          ...settings,
          deliverTo: {
            ...settings.deliverTo,
            description: `${settings.deliverTo.description} Omit to keep the current destination; 'topic' stops posting to a Channel.`,
          },
          paused: {
            description: 'true pauses it (calls are refused, nothing runs); false resumes it.',
            type: 'boolean',
          },
          webhookId,
        },
      },
    },
    {
      name: WebhookApiName.setWebhookRoute,
      humanIntervention: 'required',
      description:
        'Attach or update this Channel (or Thread) on an existing custom webhook’s ordered if / else-if / else branches. Pass branchId to add this Channel in parallel to an existing branch, condition to create/update a conditional branch, or fallback: true for the trailing otherwise branch.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: {
          branchId: {
            description:
              'Existing branch id (br_…) from listWebhooks (webhooks[].branches[].id) to attach this Channel/Thread onto in parallel, or update its condition/formatting.',
            type: 'string',
          },
          condition: {
            description:
              'Natural-language matching condition for an if / else-if branch. Omit when attaching to the trailing otherwise branch (`fallback: true`) or keeping an existing branch condition.',
            type: 'string',
          },
          enabled: {
            description:
              'Whether this branch/route is active (default true). Pass false to pause it without deleting.',
            type: 'boolean',
          },
          fallback: {
            description:
              'When true, attaches this Channel/Thread to the trailing otherwise (else) branch that receives events matching no earlier conditional branch.',
            type: 'boolean',
          },
          instructions: {
            description:
              'Optional Channel-specific formatting instructions for messages posted to this Channel (or legacy combined screening rule when condition is omitted). Pass an empty string to use the webhook main task output.',
            type: 'string',
          },
          target: {
            description:
              "Where posts land in this Channel: 'channel' (default) = the Channel's main timeline, 'thread' = only the Thread this conversation is in.",
            enum: ['channel', 'thread'],
            type: 'string',
          },
          webhookId,
        },
      },
    },
    {
      name: WebhookApiName.removeWebhookRoute,
      humanIntervention: 'required',
      description:
        'Remove a Channel delivery target from a custom webhook, stopping deliveries to that Channel without affecting other Channels or the webhook itself.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: {
          routeId: {
            description:
              'Specific route id (rt_…) from listWebhooks (webhooks[].routes[].id). Omit to remove the route for the current Channel or Thread.',
            type: 'string',
          },
          target: {
            description:
              "When routeId is omitted: 'channel' (default) removes the route for this Channel's main timeline; 'thread' removes the route for this Thread.",
            enum: ['channel', 'thread'],
            type: 'string',
          },
          webhookId,
        },
      },
    },
    {
      name: WebhookApiName.sendTestWebhook,
      humanIntervention: 'required',
      description:
        'Send a sample call to a custom webhook through the real receiver. It wakes the agent like a real caller would and uses credits.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: { webhookId },
      },
    },
    {
      name: WebhookApiName.listWebhookCalls,
      humanIntervention: 'never',
      description:
        'List the calls a custom webhook received, newest first: when, a preview of what was sent, and whether it ran the agent (and in which topic) or why not.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: {
          cursor: {
            additionalProperties: false,
            description: 'nextCursor from the previous listWebhookCalls result, for older calls.',
            properties: { createdAt: { type: 'string' }, id: { type: 'string' } },
            required: ['createdAt', 'id'],
            type: 'object',
          },
          webhookId,
        },
      },
    },
    {
      name: WebhookApiName.deleteWebhook,
      humanIntervention: 'required',
      description:
        'Delete a custom webhook of this agent for good: its URL refuses calls and its key stops working.',
      parameters: {
        type: 'object',
        required: ['webhookId'],
        properties: { webhookId },
      },
    },
  ],
};
