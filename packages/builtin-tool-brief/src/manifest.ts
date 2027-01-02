import { BRIEF_DECISION_LIMITS, type BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { BriefApiName } from './types';

/** One line of what the user weighs, on the brief or on one of its actions. */
const pointsSchema = (description: string) => ({
  description,
  items: {
    properties: {
      label: {
        description: 'What the line is about, in a word or two, e.g. "Risk".',
        maxLength: BRIEF_DECISION_LIMITS.pointLabelLength,
        type: 'string',
      },
      note: {
        description: 'A quieter line under the text.',
        maxLength: BRIEF_DECISION_LIMITS.pointNoteLength,
        type: 'string',
      },
      text: {
        description: 'One sentence.',
        maxLength: BRIEF_DECISION_LIMITS.pointTextLength,
        type: 'string',
      },
    },
    required: ['label', 'text'],
    type: 'object',
  },
  maxItems: BRIEF_DECISION_LIMITS.maxPoints,
  type: 'array',
});

export const BriefIdentifier = 'builtin-brief';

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
              'Custom action buttons for the user. Ignored when type is "result" (result briefs render a fixed approve button). For other types, if omitted, defaults are generated based on type. Each action has key (identifier), label (display text), and type ("resolve" to close, "comment" to prompt feedback). On a decision, every "resolve" action is something you will do: none that only means no or later, unless that is what you advise (then name it in recommendedAction).',
            items: {
              properties: {
                key: { description: 'Action identifier, e.g. "approve", "split"', type: 'string' },
                label: { description: 'Display label, e.g. "✅ Agree to split"', type: 'string' },
                note: {
                  description:
                    'Decision briefs only: what picking it means, in one line. Give it on every resolve action when the user chooses between ways.',
                  maxLength: BRIEF_DECISION_LIMITS.pointNoteLength,
                  type: 'string',
                },
                points: pointsSchema(
                  'Decision briefs only: what you do once it is picked, step by step, e.g. "First", "Then".',
                ),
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
              'Decision briefs only: the exact text an outward action will send if the user approves (a reply to a customer, an email, a post, a PR comment), shown for the user to read before deciding.',
            properties: {
              label: {
                description: 'What the draft is, e.g. "Reply to customer", "PR comment".',
                type: 'string',
              },
              text: { description: 'The draft text itself.', type: 'string' },
            },
            required: ['text'],
            type: 'object',
          },
          noChange: {
            description:
              'Reports only ("result" or "insight"): true when there is nothing new since the last one, so it stays off the home page; the run itself stays on the task. Such a brief carries no card.',
            type: 'boolean',
          },
          points: pointsSchema(
            'Decision briefs only: what the user weighs, one line each, up to 5. Always what happens if nothing is done ("If not") and the risk ("Risk").',
          ),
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
              'Decision briefs only: the evidence the decision rests on, up to 10, each shown as its own row instead of being buried in the summary. Evidence is whatever the user should see to decide, not only code: a message someone sent, a figure, an order, a task, a document, a link, a PR.',
            items: {
              properties: {
                stats: {
                  description:
                    'Short tags under the row, e.g. "¥12k / yr", "+18% WoW", "CI 12/12".',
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
                quote: {
                  description:
                    'The words themselves when they are the evidence, e.g. what a customer wrote; shown as a quote.',
                  type: 'string',
                },
                subtitle: {
                  description:
                    'Second line, e.g. "Customer A · email · Friday" or "#24765 · all green".',
                  type: 'string',
                },
                title: { type: 'string' },
                type: {
                  description:
                    "Picks the icon: 'message' (feedback, an email, a remark), 'data' (a metric, an order, a bill), 'task', 'document', 'file', 'link', or 'pr' / 'issue' for code.",
                  enum: ['message', 'data', 'task', 'document', 'file', 'link', 'pr', 'issue'],
                  type: 'string',
                },
                url: {
                  description:
                    'Opened on click: an http(s) link, or an app path such as "/task/T-12" for something inside LobeHub.',
                  type: 'string',
                },
              },
              required: ['title'],
              type: 'object',
            },
            type: 'array',
          },
          suggestion: {
            description:
              'Decision briefs only: your advice in one or two sentences, e.g. "Refund in full; it is her second outage this month." Keep it out of the summary.',
            type: 'string',
          },
          summary: {
            description:
              'Detailed summary content of the brief. For a decision, the background the user needs; put advice, evidence and drafts in their own fields.',
            type: 'string',
          },
          surfaceId: {
            description:
              'The surfaceId of a card you drew in this run with lobe-a2ui renderUI, shown under the title. One card with one point (one line chart, one set of steps, or one number with bars), readable at phone width. Do not repeat the title in it. Display only: no buttons, forms or inputs.',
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
