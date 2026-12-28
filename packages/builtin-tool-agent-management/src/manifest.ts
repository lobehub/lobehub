import {
  AGENT_CHARACTER_NOTE_COUNT,
  AGENT_GENDERS,
  AGENT_PERSONA_TRAIT_COUNT,
  AGENT_PERSONA_TRAIT_LENGTH,
  type BuiltinToolManifest,
  MBTI_TYPES,
  SPEAKING_STYLE_MAX_LENGTH,
  ZODIAC_SIGNS,
} from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { AgentManagementApiName, AgentManagementIdentifier } from './types';

const SPEAKING_STYLE_DESCRIPTION = `How the agent talks. Two parts work best: how it types (length, punctuation, spacing, the few filler words it uses and when), then three to five short lines it would really send in a chat, typed that way. Lines shape the voice far more than adjectives do. Only the style, not duties, looks or rules. The agent's replies and the short line that opens a reply in a group chat both follow it. At most ${SPEAKING_STYLE_MAX_LENGTH} characters; an empty string removes it.`;

// An agent has two identity fields. Described as "display name", `title` took
// the name whenever a user renamed an agent, and its role was lost.
const AGENT_NAME_DESCRIPTION =
  'The agent\'s personal name: what people call it ("Alice", "小艾"). Not its role, which is `title`.';
const AGENT_TITLE_DESCRIPTION =
  'The agent\'s role or job title: what it does ("Growth Analyst", "运营增长分析"). Not its name, which is `name`.';

export const AgentManagementManifest: BuiltinToolManifest = {
  api: [
    // ==================== Agent CRUD ====================
    {
      description:
        'Create a new AI agent with custom configuration. The agent will be added to your workspace and can be used for conversations or tasks.',
      name: AgentManagementApiName.createAgent,
      parameters: {
        properties: {
          name: {
            description: `${AGENT_NAME_DESCRIPTION} Set it only when the user gives the agent a name.`,
            type: 'string',
          },
          title: {
            description: `${AGENT_TITLE_DESCRIPTION} Required.`,
            type: 'string',
          },
          description: {
            description: 'A brief description of what the agent does',
            type: 'string',
          },
          systemRole: {
            description:
              "The system prompt that defines the agent's personality, expertise, and behavior. This is the core instruction for the agent.",
            type: 'string',
          },
          avatar: {
            description: 'Agent avatar (emoji like "🤖" or image URL)',
            type: 'string',
          },
          model: {
            description:
              'The AI model to use: an exact ID from the available models in the injected context. Set provider together with it.',
            type: 'string',
          },
          provider: {
            description: 'The AI provider (e.g., "openai", "anthropic", "google")',
            type: 'string',
          },
          plugins: {
            description: 'Array of plugin identifiers to enable for this agent',
            items: { type: 'string' },
            type: 'array',
          },
          openingMessage: {
            description: 'Welcome message displayed when starting a new conversation',
            type: 'string',
          },
          openingQuestions: {
            description:
              'Suggested questions to help users start the conversation. Mark a part the user must fill in as [[hint]], at most two per question, e.g. "Review the source code of [[repository URL or local path]]".',
            items: { type: 'string' },
            type: 'array',
          },
          tags: {
            description: 'Tags for categorizing the agent',
            items: { type: 'string' },
            type: 'array',
          },
        },
        required: ['title'],
        type: 'object',
      },
    },
    {
      description:
        'Update an existing agent configuration. Only include fields you want to change.',
      name: AgentManagementApiName.updateAgent,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to update',
            type: 'string',
          },
          config: {
            description: 'Partial agent configuration to update',
            properties: {
              chatConfig: {
                description: 'Chat settings to change; settings left out are kept',
                properties: {
                  speakingStyle: {
                    description: SPEAKING_STYLE_DESCRIPTION,
                    maxLength: SPEAKING_STYLE_MAX_LENGTH,
                    type: 'string',
                  },
                },
                type: 'object',
              },
              model: {
                description: 'The AI model to use',
                type: 'string',
              },
              provider: {
                description: 'The AI provider',
                type: 'string',
              },
              systemRole: {
                description: 'The system prompt',
                type: 'string',
              },
              plugins: {
                description: 'Array of enabled plugin identifiers',
                items: { type: 'string' },
                type: 'array',
              },
              openingMessage: {
                description: 'Opening message for new conversations',
                type: 'string',
              },
              openingQuestions: {
                description:
                  'Suggested opening questions. Mark a part the user must fill in as [[hint]], at most two per question, e.g. "Review the source code of [[repository URL or local path]]".',
                items: { type: 'string' },
                type: 'array',
              },
            },
            type: 'object',
          },
          meta: {
            description: 'Partial metadata to update',
            properties: {
              name: {
                description: `${AGENT_NAME_DESCRIPTION} To rename an agent, change this and leave \`title\` alone.`,
                type: 'string',
              },
              title: {
                description: `${AGENT_TITLE_DESCRIPTION} Change it only when the role changes.`,
                type: 'string',
              },
              description: {
                description: 'Agent description',
                type: 'string',
              },
              avatar: {
                description: 'Agent avatar',
                type: 'string',
              },
              tags: {
                description: 'Tags for categorization',
                items: { type: 'string' },
                type: 'array',
              },
            },
            type: 'object',
          },
          profile: {
            description:
              'Character card (角色卡) of the agent. Replaces the whole profile: include every field you want to keep — omitted fields are cleared, and an empty object clears the whole card. Leave `profile` out when the card should not change. To design the card and generate its artwork, read the character-card reference in the lobehub skill (references/character-card).',
            properties: {
              artworkDirection: {
                description: 'Free-text appearance direction the character artwork follows',
                type: 'string',
              },
              artworkReferenceImage: {
                description: 'URL of a reference image that keeps the character consistent',
                type: 'string',
              },
              artworkStyle: {
                description:
                  'Id of the artwork style preset (e.g. "anime", "lineArt", "lobe", "painterly", "pixel")',
                type: 'string',
              },
              catchphrase: {
                description:
                  'The line this character always says; the quote on its card. At most 12 words or 18 Chinese characters, no quotation marks.',
                type: 'string',
              },
              characterNotes: {
                description: `Exactly ${AGENT_CHARACTER_NOTE_COUNT} captioned details: the first two are habits (filmable; one shows how it treats people, one is a small flaw), the last two are objects it carries (the first belongs to its job, the second says who it is).`,
                items: {
                  properties: {
                    description: { type: 'string' },
                    title: { type: 'string' },
                  },
                  required: ['title', 'description'],
                  type: 'object',
                },
                maxItems: AGENT_CHARACTER_NOTE_COUNT,
                minItems: AGENT_CHARACTER_NOTE_COUNT,
                type: 'array',
              },
              characterSheet: {
                description:
                  'URL of the landscape character sheet: the full figure from three angles, expressions, the carried objects and a palette',
                type: 'string',
              },
              fullBodyArtwork: {
                description: 'URL of the head-to-toe artwork of the same character',
                type: 'string',
              },
              gender: { enum: [...AGENT_GENDERS], type: 'string' },
              mbti: { enum: [...MBTI_TYPES], type: 'string' },
              personaTraits: {
                description: `Character labels a friend would call it to its face — at least one is a flaw, none is a praise word from a job advert. At most ${AGENT_PERSONA_TRAIT_COUNT}, each at most ${AGENT_PERSONA_TRAIT_LENGTH} characters, no punctuation.`,
                items: { type: 'string' },
                maxItems: AGENT_PERSONA_TRAIT_COUNT,
                type: 'array',
              },
              zodiac: { enum: [...ZODIAC_SIGNS], type: 'string' },
            },
            type: 'object',
          },
        },
        required: ['agentId'],
        type: 'object',
      },
    },
    {
      description:
        'Delete an agent from your workspace. This action cannot be undone. The agent and its associated session will be removed.',
      humanIntervention: 'required',
      name: AgentManagementApiName.deleteAgent,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to delete',
            type: 'string',
          },
        },
        required: ['agentId'],
        type: 'object',
      },
    },

    {
      description:
        'Get the detailed configuration and metadata of an agent, including its system prompt, model, provider, plugins, character card (profile), and other settings. For heterogeneous agents (external CLI/runtime such as Claude Code or Codex) the result also describes the external runtime and its capabilities (filesystem/shell access, where it runs) — use this to judge whether the agent can carry out coding/software-engineering tasks.',
      name: AgentManagementApiName.getAgentDetail,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to get details for',
            type: 'string',
          },
        },
        required: ['agentId'],
        type: 'object',
      },
    },
    {
      description:
        'Duplicate an existing agent to create a copy with the same configuration. Optionally provide a new title (role) for the duplicated agent.',
      name: AgentManagementApiName.duplicateAgent,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to duplicate',
            type: 'string',
          },
          newTitle: {
            description:
              'Optional new title (role) for the duplicated agent. If not provided, the original title with a "Copy" suffix will be used.',
            type: 'string',
          },
        },
        required: ['agentId'],
        type: 'object',
      },
    },
    {
      description:
        "Install a plugin/tool for an agent. This tool ALWAYS REQUIRES user approval before installation, even in auto-run mode. Use 'official' source for builtin tools, Composio integrations, and LobehubSkill providers. Use 'market' source for MCP marketplace plugins.",
      // An install adds a third-party endpoint the agent's later runs call
      humanIntervention: 'always',
      name: AgentManagementApiName.installPlugin,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to install the plugin for',
            type: 'string',
          },
          identifier: {
            description: 'The plugin identifier to install',
            type: 'string',
          },
          source: {
            description:
              "Plugin source: 'official' (builtin tools, Composio, LobehubSkill) or 'market' (MCP marketplace)",
            enum: ['official', 'market'],
            type: 'string',
          },
        },
        required: ['agentId', 'identifier', 'source'],
        type: 'object',
      },
    },

    {
      description:
        "Search for tools (MCP plugins) in the LobeHub marketplace. Use this when the user wants a capability that no plugin in the injected context provides, then pass a result's identifier to installPlugin with source 'market'. Each result reports whether it is already installed.",
      name: AgentManagementApiName.searchMarketTools,
      parameters: {
        properties: {
          category: {
            description:
              'Optional: filter by category. Available categories: developer, productivity, web-search, tools, media-generate, etc.',
            type: 'string',
          },
          pageSize: {
            description: 'Optional: number of results to return (default: 10, max: 20).',
            type: 'number',
          },
          query: {
            description:
              'Optional: search keywords to find specific tools. Leave empty to browse all available tools.',
            type: 'string',
          },
        },
        required: [],
        type: 'object',
      },
    },

    // ==================== Prompt ====================
    {
      description:
        "Update an agent's system prompt. Use this instead of updateAgent when you only need to change the system prompt — it's simpler, avoids nested config objects, and clears stale editor data automatically.",
      name: AgentManagementApiName.updatePrompt,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to update the prompt for',
            type: 'string',
          },
          prompt: {
            description: 'The new system prompt content',
            type: 'string',
          },
        },
        required: ['agentId', 'prompt'],
        type: 'object',
      },
    },

    // ==================== Search ====================
    {
      description:
        "Search for agents in your workspace or the marketplace. Use 'user' source to find your own agents, 'market' for marketplace agents, or 'all' for both. Results are paginated: the response reports the real total, and you can page through workspace agents with 'offset'. Each result carries an `origin` (workspace/market) and, for heterogeneous agents, a `heteroType` (e.g. claude-code, codex) — those are backed by an external CLI/device runtime and can execute coding/agentic tasks directly, so you can hand a task to them without further setup.",
      name: AgentManagementApiName.searchAgent,
      parameters: {
        properties: {
          keyword: {
            description: 'Search keywords to find agents by name or description',
            type: 'string',
          },
          source: {
            description:
              "Where to search: 'user' (your agents), 'market' (marketplace), 'all' (both). Default: 'all'",
            enum: ['user', 'market', 'all'],
            type: 'string',
          },
          category: {
            description:
              'Category filter for marketplace search (e.g., "programming", "writing", "translation")',
            type: 'string',
          },
          limit: {
            default: 10,
            description: 'Maximum number of results to return (default: 10, max: 20)',
            type: 'number',
          },
          offset: {
            default: 0,
            description:
              'Number of workspace agents to skip, for pagination (e.g. offset=20 with limit=20 returns agents 21-40). Not applied to marketplace results.',
            type: 'number',
          },
        },
        required: [],
        type: 'object',
      },
    },

    // ==================== Execution ====================
    {
      description: 'Call an agent to handle a specific task or respond to an instruction.',
      name: AgentManagementApiName.callAgent,
      parameters: {
        properties: {
          agentId: {
            description: 'The ID of the agent to call',
            type: 'string',
          },
          instruction: {
            description:
              'The instruction or task for the agent to execute. Be specific about expected deliverables.',
            type: 'string',
          },
          runInBackground: {
            description:
              'Optional. Start the agent and get control back immediately instead of waiting for its reply. Use it only when you have other independent work to do meanwhile, or when the user should not wait on this reply. The reply arrives later as a message from that agent (waking you up if your turn has ended) — never poll or wait for it. Default is false: wait for the reply in this turn.',
            type: 'boolean',
          },
          skipCallSupervisor: {
            default: false,
            description:
              'If true (and in a group context), the orchestration will end after this agent responds, without calling the supervisor again. Only relevant when used within agent groups.',
            type: 'boolean',
          },
        },
        required: ['agentId', 'instruction'],
        type: 'object',
      },
    },
  ],
  identifier: AgentManagementIdentifier,
  meta: {
    avatar: '🤖',
    description:
      'Create, manage, and orchestrate AI agents, including updating your own system prompt, name, and settings',
    title: 'Agent Management',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};

export { AgentManagementApiName, AgentManagementIdentifier } from './types';
