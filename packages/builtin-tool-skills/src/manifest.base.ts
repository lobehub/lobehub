import type { LobeChatPluginApi } from '@lobechat/types';

import { SkillsApiName } from './types';

export const activateSkillApi: LobeChatPluginApi = {
  description:
    'Activate a skill by name to load its instructions. Skills are reusable instruction packages that extend your capabilities. Returns the skill content that you should follow to complete the task. If the skill is not found, returns a list of available skills.',
  name: SkillsApiName.activateSkill,
  parameters: {
    properties: {
      name: {
        description: 'The exact name of the skill to activate.',
        type: 'string',
      },
    },
    required: ['name'],
    type: 'object',
  },
};

export const readReferenceApi: LobeChatPluginApi = {
  description:
    "Read a reference file attached to a skill. Use this to load additional context files mentioned in a skill's content. Requires the id returned by activateSkill and the file path.",
  name: SkillsApiName.readReference,
  parameters: {
    properties: {
      id: {
        description: 'The skill ID or name returned by activateSkill.',
        type: 'string',
      },
      path: {
        description:
          'The virtual path of the reference file to read. Must be a path mentioned in the skill content.',
        type: 'string',
      },
    },
    required: ['id', 'path'],
    type: 'object',
  },
};

export const exportFileApi: LobeChatPluginApi = {
  description:
    'Export a file generated during skill execution to cloud storage. Use this to save outputs, results, or generated files for the user to download. The file will be uploaded and a permanent download URL will be returned.',
  name: SkillsApiName.exportFile,
  parameters: {
    properties: {
      filename: {
        description: 'The name for the exported file (e.g., "result.csv", "output.pdf")',
        type: 'string',
      },
      path: {
        description:
          'The path of the file in the skill execution environment to export (e.g., "./output/result.csv")',
        type: 'string',
      },
    },
    required: ['path', 'filename'],
    type: 'object',
  },
};

export const runCommandApi: LobeChatPluginApi = {
  description:
    'Execute a shell command. Returns the command output, stderr, and exit code. Note: Default shell is /bin/sh (dash/ash), not bash. The `source` command may not work; use `bash -c "source file && cmd"` if needed.',
  humanIntervention: 'required',
  name: SkillsApiName.runCommand,
  parameters: {
    properties: {
      command: {
        description:
          'The shell command to execute. Note: Default shell is /bin/sh, not bash. Use `bash -c "..."` for bash-specific features.',
        type: 'string',
      },
      description: {
        description:
          'Clear description of what this command does (5-10 words, in active voice). Use the same language as the user input.',
        type: 'string',
      },
    },
    required: ['command'],
    type: 'object',
  },
};

export const execScriptBaseParams = {
  command: {
    description:
      'The shell command to execute. Note: Default shell is /bin/sh, not bash. Use `bash -c "..."` for bash-specific features like `source`.',
    type: 'string' as const,
  },
  description: {
    description:
      'Clear description of what this command does (5-10 words, in active voice). Use the same language as the user input.',
    type: 'string' as const,
  },
};

/**
 * `execScript.command` on a routed device: it runs through Local System
 * `runCommand` in the device's default shell, which may be PowerShell, cmd.exe,
 * Git Bash or a POSIX shell — the `/bin/sh` note above only holds in the sandbox.
 */
export const execScriptDeviceCommandDescription =
  "The shell command to execute. It runs in the device's default shell (the shell named in the Local System instructions, e.g. PowerShell, cmd.exe or a POSIX shell); write that shell's syntax.";

// ==================== Skill authoring ====================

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

/**
 * The authoring APIs: the conversation's agent creates and versions its own
 * skills. Offered wherever a normal agent run sees the skills tool, never in
 * the Agent Share projection (`AGENT_SHARE_SKILL_API_NAMES`).
 */
export const skillAuthoringApis: LobeChatPluginApi[] = [
  {
    description:
      "List this agent's own skills: name, id, latest version and description. Check it before creating a skill so you update an existing one instead of adding a near-duplicate.",
    name: SkillsApiName.listSkills,
    parameters: {
      additionalProperties: false,
      properties: {},
      type: 'object',
    },
  },
  {
    description:
      "Read one of this agent's skills by name or id: the SKILL.md body, the full content of every file and the version history. Read before updateSkill and pass the returned version as baseVersion.",
    name: SkillsApiName.getSkill,
    parameters: {
      additionalProperties: false,
      properties: targetProperties,
      type: 'object',
    },
  },
  {
    description:
      'Create a new skill for this agent in one call: the SKILL.md instructions as body plus every script, reference or template as files. Publishes version 1. Fails if the agent already has a skill with this name — then update that skill instead.',
    name: SkillsApiName.createSkill,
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
    name: SkillsApiName.updateSkill,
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
];

export const manifestMeta = {
  avatar: '🛠️',
  description: "Activate and use reusable skill packages, and write this agent's own skills",
  title: 'Skills',
};
