import type { BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { BriefApiName } from './types';

export const BriefIdentifier = 'lobe-brief';

export const BriefManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        "Create a brief to report progress, deliver results, or request decisions from the user. Use type 'decision' when you need user input, 'result' for deliverables, 'insight' for observations. Default actions are auto-generated based on type, but you can customize them.",
      name: BriefApiName.createBrief,
      parameters: {
        properties: {
          actions: {
            description:
              'Custom action buttons for the user. Ignored when type is "result" (result briefs render a fixed approve button). For other types, if omitted, defaults are generated based on type. Each action has key (identifier), label (display text), and type ("resolve" to close, "comment" to prompt feedback).',
            items: {
              properties: {
                key: { description: 'Action identifier, e.g. "approve", "split"', type: 'string' },
                label: { description: 'Display label, e.g. "✅ Agree to split"', type: 'string' },
                type: {
                  description: '"resolve" closes the brief, "comment" prompts for text input',
                  enum: ['resolve', 'comment'],
                  type: 'string',
                },
              },
              required: ['key', 'label', 'type'],
              type: 'object',
            },
            type: 'array',
          },
          draft: {
            description:
              'Decision briefs only: the exact text an outward action will send if the user approves (a PR comment, a reply to an author), shown for the user to read before deciding.',
            properties: {
              label: { description: 'What the draft is, e.g. "PR comment".', type: 'string' },
              text: { description: 'The draft text itself.', type: 'string' },
            },
            required: ['text'],
            type: 'object',
          },
          priority: {
            description:
              "How soon the user should look. 'urgent': needs attention now — it is pinned to the user's \"Needs you\" queue until handled, so reserve it for blockers, risks, or time-sensitive findings. 'normal': worth reading today. 'info' (default): background, fine to skim.",
            enum: ['urgent', 'normal', 'info'],
            type: 'string',
          },
          recommendedAction: {
            description:
              'Decision briefs only: the key of the action you advise; it is set apart among the buttons.',
            type: 'string',
          },
          refs: {
            description:
              'Decision briefs only: the evidence the decision rests on (PRs, issues, pages, documents), up to 10, each shown as its own row instead of being buried in the summary.',
            items: {
              properties: {
                stats: {
                  description: 'Short counters under the row, e.g. "CI 12/12", "+412 −96".',
                  items: {
                    properties: {
                      label: { type: 'string' },
                      tone: { enum: ['ok', 'warn', 'danger'], type: 'string' },
                    },
                    required: ['label'],
                    type: 'object',
                  },
                  type: 'array',
                },
                subtitle: {
                  description: 'Second line, e.g. "#24765 · all green".',
                  type: 'string',
                },
                title: { type: 'string' },
                type: { enum: ['pr', 'issue', 'url', 'document', 'file'], type: 'string' },
                url: { description: 'http(s) link opened on click.', type: 'string' },
              },
              required: ['title'],
              type: 'object',
            },
            type: 'array',
          },
          suggestion: {
            description:
              'Decision briefs only: your advice in one or two sentences, e.g. "Approve; I\'ll watch canary for an hour after merge." Keep it out of the summary.',
            type: 'string',
          },
          summary: {
            description:
              'Detailed summary content of the brief. For a decision, the background the user needs; put advice, evidence and drafts in their own fields.',
            type: 'string',
          },
          title: {
            description: 'A short title for the brief.',
            type: 'string',
          },
          type: {
            description:
              "The type of brief: 'decision' for user input needed, 'result' for deliverables, 'insight' for observations.",
            enum: ['decision', 'result', 'insight'],
            type: 'string',
          },
        },
        required: ['type', 'title', 'summary'],
        type: 'object',
      },
    },
    {
      description:
        'Pause execution and request the user to review your work before continuing. Use at natural review points.',
      humanIntervention: 'required',
      name: BriefApiName.requestCheckpoint,
      parameters: {
        properties: {
          reason: {
            description: 'The reason for requesting a checkpoint.',
            type: 'string',
          },
        },
        required: ['reason'],
        type: 'object',
      },
    },
  ],
  identifier: BriefIdentifier,
  meta: {
    avatar: '📋',
    description: 'Report progress, deliver results, and request user decisions',
    title: 'Brief Tools',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
