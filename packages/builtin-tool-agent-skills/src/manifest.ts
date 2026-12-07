import type { BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { AgentSkillsApiName, AgentSkillsIdentifier } from './types';

const targetProperties = {
  id: {
    description: 'Skill id, as returned by listSkills / createSkill. Pass this or name.',
    type: 'string',
  },
  name: {
    description: 'Skill name, e.g. "weekly-report". Pass this or id.',
    type: 'string',
  },
} as const;

const fileSchema = {
  additionalProperties: false,
  properties: {
    content: {
      description: 'Full UTF-8 text of the file. Never a placeholder or an excerpt.',
      type: 'string',
    },
    path: {
      description:
        'Relative path inside the skill, e.g. "scripts/check.py", "references/api.md", "templates/report.md". Not "SKILL.md", not absolute, no "..".',
      type: 'string',
    },
  },
  required: ['path', 'content'],
  type: 'object',
} as const;

const noteProperty = {
  description: 'One short line on why this version exists, shown in the version history.',
  type: 'string',
} as const;

export const AgentSkillsManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        "List this agent's own skills: name, id, latest version and description. Check it before creating a skill so you update an existing one instead of adding a near-duplicate.",
      name: AgentSkillsApiName.listSkills,
      parameters: {
        additionalProperties: false,
        properties: {},
        type: 'object',
      },
    },
    {
      description:
        "Read one of this agent's skills by name or id: the SKILL.md body, the full content of every file and the version history. Read before updateSkill and pass the returned version as baseVersion.",
      name: AgentSkillsApiName.getSkill,
      parameters: {
        additionalProperties: false,
        properties: targetProperties,
        type: 'object',
      },
    },
    {
      description:
        'Create a new skill for this agent in one call: the SKILL.md instructions as body plus every script, reference or template as files. Publishes version 1. Fails if the agent already has a skill with this name — then update that skill instead.',
      name: AgentSkillsApiName.createSkill,
      parameters: {
        additionalProperties: false,
        properties: {
          body: {
            description:
              'SKILL.md body in Markdown, WITHOUT YAML frontmatter (name and description are rendered from their own arguments). Instructions for a future agent: when to use the skill, the steps, and how to use each file.',
            type: 'string',
          },
          description: {
            description: 'One line: what the skill does and when to use it.',
            type: 'string',
          },
          files: {
            description:
              'Every file the instructions use, in this same call. Omit only when the skill is instructions alone.',
            items: fileSchema,
            type: 'array',
          },
          name: {
            description:
              'Stable skill name: lowercase letters, digits and hyphens, at most 80 characters, e.g. "weekly-report".',
            type: 'string',
          },
          note: noteProperty,
        },
        required: ['name', 'description', 'body'],
        type: 'object',
      },
    },
    {
      description:
        "Publish the next version of one of this agent's skills (by name or id). Send only what changes: a new body and/or description, files.upsert to add or replace files, files.remove to delete them; everything else is kept. Pass baseVersion from getSkill; if the skill changed since, the call fails as stale and you must read it again.",
      name: AgentSkillsApiName.updateSkill,
      parameters: {
        additionalProperties: false,
        properties: {
          ...targetProperties,
          baseVersion: {
            description:
              'The version your change is based on (from getSkill). The update is refused if a newer version exists.',
            type: 'integer',
          },
          body: {
            description:
              'New SKILL.md body (Markdown, no frontmatter). Omit to keep the current one.',
            type: 'string',
          },
          description: {
            description: 'New one-line description. Omit to keep the current one.',
            type: 'string',
          },
          files: {
            additionalProperties: false,
            properties: {
              remove: {
                description: 'Paths of existing files to delete.',
                items: { type: 'string' },
                type: 'array',
              },
              upsert: {
                description: 'Files to add, or to replace by path, with their full content.',
                items: fileSchema,
                type: 'array',
              },
            },
            type: 'object',
          },
          note: noteProperty,
        },
        type: 'object',
      },
    },
  ],
  identifier: AgentSkillsIdentifier,
  meta: {
    avatar: '🧩',
    description:
      "Create and update this agent's own skills: SKILL.md instructions plus their scripts, references and templates, versioned as one package.",
    title: 'Agent Skills',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
