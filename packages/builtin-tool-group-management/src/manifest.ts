import type { BuiltinToolManifest } from '@lobechat/types';

import { isDesktop } from './const';
import { systemPrompt } from './systemRole';
import { GroupManagementApiName } from './types';

export const GroupManagementIdentifier = 'builtin-group-management';

export const GroupManagementManifest: BuiltinToolManifest = {
  api: [
    // ==================== Flow ====================
    {
      description:
        "Run one step of the group's flow and wait for its result. Without arguments it runs the next step: the first one for new work, the step to redo after a check did not pass, otherwise the following one. The server composes the instructions for the members, passes earlier results on and keeps to the order. Call it once per turn and read the result before the next call.",
      name: GroupManagementApiName.runFlowStep,
      parameters: {
        properties: {
          agentIds: {
            description:
              'Only when the user wants someone else for this step: the members to run instead of the ones the flow names.',
            items: { type: 'string' },
            type: 'array',
          },
          newRun: {
            description: 'Start over with a new run. Only when the user asks for it.',
            type: 'boolean',
          },
          note: {
            description:
              'Extra words for the members of this step, e.g. what the user wants changed. Leave out what the flow and the user request already say.',
            type: 'string',
          },
          only: {
            description: 'Try the named step on its own, without the rest of the flow.',
            type: 'boolean',
          },
          stepId: {
            description:
              'Id or number of the step to run. Only when the user asks to redo, skip or try a certain step.',
            type: 'string',
          },
        },
        required: [],
        type: 'object',
      },
    },
    {
      description:
        "Change the group's flow or its run limits when the user describes how the group should work. Pass the complete new list of steps, unchanged ones included, and keep the ids of steps that stay. Leave out what does not change (steps, stepByStep or limits).",
      name: GroupManagementApiName.updateFlow,
      parameters: {
        properties: {
          limits: {
            description: 'What one run may use up. null removes a limit.',
            properties: {
              compressionThreshold: {
                description:
                  'Share of the context window, 0.3 to 0.95, at which the conversation is compressed.',
                type: ['number', 'null'],
              },
              maxCost: { description: 'US dollars.', type: ['number', 'null'] },
              maxDuration: {
                description: 'Minutes of work. Waiting for the user is not counted.',
                type: ['number', 'null'],
              },
            },
            type: 'object',
          },
          stepByStep: {
            description: 'Stop after every step and ask the user.',
            type: 'boolean',
          },
          steps: {
            description: 'All steps in order.',
            items: {
              properties: {
                agentIds: {
                  description:
                    'Members doing the step, all at once when there are several. Only for type "agents".',
                  items: { type: 'string' },
                  type: 'array',
                },
                id: {
                  description: 'Id of an existing step that stays. Leave out for a new one.',
                  type: 'string',
                },
                inputs: {
                  description:
                    'Ids or numbers of the earlier steps whose results the members read. Leave out for all of them.',
                  items: { type: 'string' },
                  type: 'array',
                },
                instruction: {
                  description: 'What to do in this step, in the language of the user.',
                  type: 'string',
                },
                onFail: {
                  description: 'Where the work goes when passCriteria is not met.',
                  properties: {
                    backTo: {
                      description: 'Id or number of the earlier step that redoes the work.',
                      type: 'string',
                    },
                    maxRetries: {
                      default: 2,
                      description: 'How often it may go back before the user is asked.',
                      type: 'number',
                    },
                  },
                  required: ['backTo'],
                  type: 'object',
                },
                passCriteria: {
                  description:
                    'For a step that checks earlier work: what has to be true for it to pass.',
                  type: 'string',
                },
                title: { description: 'Two to six words.', type: 'string' },
                type: {
                  description:
                    '"agents": members do it. "confirm": the user looks and decides. "leader": you do it yourself in the conversation, e.g. writing the final summary.',
                  enum: ['agents', 'confirm', 'leader'],
                  type: 'string',
                },
              },
              required: ['title', 'type'],
              type: 'object',
            },
            type: 'array',
          },
        },
        required: [],
        type: 'object',
      },
    },

    // ==================== Communication Coordination ====================
    {
      description:
        "Let a specific agent speak in the conversation. This is synchronous and waits for the agent's response. Use this for focused, single-agent interactions.",
      name: GroupManagementApiName.speak,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent who should respond.',
            type: 'string',
          },
          instruction: {
            description:
              "Optional instruction or context to guide the agent's response. If omitted, the agent responds based on conversation context.",
            type: 'string',
          },
          skipCallSupervisor: {
            default: false,
            description:
              'If true, the orchestration will end after this agent responds, without calling the supervisor again. Use this when the user explicitly requests a specific agent (e.g., "@Designer, help me review this UI") and no further orchestration is needed.',
            type: 'boolean',
          },
        },
        required: ['agentId'],
        type: 'object',
      },
    },
    {
      description:
        'Let multiple agents respond simultaneously. All specified agents will generate responses in parallel, providing multiple perspectives. Use this when diverse viewpoints are valuable.',
      name: GroupManagementApiName.broadcast,
      parameters: {
        properties: {
          agentIds: {
            description: 'Array of agent IDs who should respond.',
            items: { type: 'string' },
            type: 'array',
          },
          instruction: {
            description:
              'Optional shared instruction for all agents. Each agent interprets it based on their role.',
            type: 'string',
          },
          skipCallSupervisor: {
            default: false,
            description:
              'If true, the orchestration will end after all agents respond, without calling the supervisor again. Use this when the user explicitly requests specific agents and no further orchestration is needed.',
            type: 'boolean',
          },
        },
        required: ['agentIds'],
        type: 'object',
      },
    },
    // {
    //   description:
    //     'Delegate the conversation entirely to a specific agent. The supervisor exits orchestration mode and the delegated agent takes full control until explicitly recalled.',
    //   name: GroupManagementApiName.delegate,
    //   parameters: {
    //     properties: {
    //       agentId: {
    //         description: 'The ID of the agent to delegate the conversation to.',
    //         type: 'string',
    //       },
    //       reason: {
    //         description:
    //           'Brief explanation of why delegation is appropriate. Helps maintain conversation continuity.',
    //         type: 'string',
    //       },
    //     },
    //     required: ['agentId'],
    //     type: 'object',
    //   },
    // },

    // ==================== Task Execution ====================
    {
      description:
        'Assign an asynchronous task to an agent. The task runs in the background and results are returned to the conversation context upon completion. Ideal for longer operations.',
      name: GroupManagementApiName.executeAgentTask,
      humanIntervention: 'required',
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to execute the task.',
            type: 'string',
          },
          title: {
            description: 'Brief title describing what this task does (shown in UI).',
            type: 'string',
          },
          instruction: {
            description:
              'Clear instruction describing the task to perform. Be specific about expected deliverables.',
            type: 'string',
          },
          ...(isDesktop && {
            runInClient: {
              description:
                'Whether to run on the desktop client (for local file/shell access). MUST be true when task requires local-system tools. Default is false (server execution).',
              type: 'boolean',
            },
          }),
          timeout: {
            default: 1_800_000,
            description:
              'Maximum time in milliseconds to wait for task completion (default: 1800000, 30 minutes).',
            type: 'number',
          },
          skipCallSupervisor: {
            default: false,
            description:
              'If true, the orchestration will end after the task completes, without calling the supervisor again. Use this when the task is the final action needed.',
            type: 'boolean',
          },
        },
        required: ['agentId', 'title', 'instruction'],
        type: 'object',
      },
    },
    {
      description:
        'Assign multiple tasks to different agents to run in parallel. Each agent works independently in their own context. Use this when you need multiple agents to work on different parts of a problem simultaneously.',
      name: GroupManagementApiName.executeAgentTasks,
      humanIntervention: 'required',
      parameters: {
        properties: {
          tasks: {
            description: 'Array of tasks, each assigned to a specific agent.',
            items: {
              properties: {
                agentId: {
                  description: 'The ID of the agent to execute this task.',
                  type: 'string',
                },
                title: {
                  description: 'Brief title describing what this task does (shown in UI).',
                  type: 'string',
                },
                instruction: {
                  description:
                    'Detailed instruction for the agent to execute. Be specific about expected deliverables.',
                  type: 'string',
                },
                timeout: {
                  description:
                    'Optional timeout in milliseconds for this task (default: 1800000, 30 minutes).',
                  type: 'number',
                },
              },
              required: ['agentId', 'title', 'instruction'],
              type: 'object',
            },
            type: 'array',
          },
          skipCallSupervisor: {
            default: false,
            description:
              'If true, the orchestration will end after all tasks complete, without calling the supervisor again.',
            type: 'boolean',
          },
        },
        required: ['tasks'],
        type: 'object',
      },
    },
    // {
    //   description:
    //     'Interrupt a running agent task. Use this to stop a task that is taking too long or is no longer needed.',
    //   humanIntervention: 'always',
    //   name: GroupManagementApiName.interrupt,
    //   parameters: {
    //     properties: {
    //       taskId: {
    //         description: 'The ID of the task to interrupt (returned by executeTask).',
    //         type: 'string',
    //       },
    //     },
    //     required: ['taskId'],
    //     type: 'object',
    //   },
    // },

    // ==================== Context Management ====================
    // {
    //   description:
    //     'Summarize the current conversation and compress the context. Useful for long conversations to maintain relevant information while reducing token usage.',
    //   name: GroupManagementApiName.summarize,
    //   parameters: {
    //     properties: {
    //       focus: {
    //         description:
    //           'Optional focus area for the summary (e.g., "decisions made", "action items", "key points").',
    //         type: 'string',
    //       },
    //       preserveRecent: {
    //         default: 5,
    //         description: 'Number of recent messages to preserve in full detail (default: 5).',
    //         minimum: 0,
    //         type: 'number',
    //       },
    //     },
    //     required: [],
    //     type: 'object',
    //   },
    // },

    // ==================== Flow Control ====================
    // {
    //   description:
    //     'Define a multi-agent collaboration workflow. Creates a structured sequence of agent interactions for complex tasks.',
    //   name: GroupManagementApiName.createWorkflow,
    //   parameters: {
    //     properties: {
    //       name: {
    //         description: 'A descriptive name for this workflow.',
    //         type: 'string',
    //       },
    //       steps: {
    //         description: 'Array of workflow steps defining agent participation order.',
    //         items: {
    //           properties: {
    //             agentId: {
    //               description: 'The ID of the agent for this step.',
    //               type: 'string',
    //             },
    //             instruction: {
    //               description: 'Specific instruction for this step.',
    //               type: 'string',
    //             },
    //             waitForCompletion: {
    //               default: true,
    //               description: 'Whether to wait for this step before proceeding (default: true).',
    //               type: 'boolean',
    //             },
    //           },
    //           required: ['agentId'],
    //           type: 'object',
    //         },
    //         type: 'array',
    //       },
    //       autoExecute: {
    //         default: false,
    //         description:
    //           'Whether to immediately execute the workflow after creation (default: false).',
    //         type: 'boolean',
    //       },
    //     },
    //     required: ['name', 'steps'],
    //     type: 'object',
    //   },
    // },
  ],
  identifier: GroupManagementIdentifier,
  meta: {
    avatar: '👥',
    description: 'Orchestrate and manage multi-agent group conversations',
    title: 'Group Management',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};

export { GroupManagementApiName } from './types';
