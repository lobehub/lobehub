import type { LobeChatPluginApi } from '@lobechat/types';

import { SKILL_CHANGE_TYPES, SkillsApiName } from './types';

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
      timeout: {
        description:
          'How long to wait for the command, in milliseconds (default 60000, max 600000). Does not kill the command when it elapses — the result carries a `shell_id` for getCommandOutput. Size it to the work: an install or build deserves one long wait rather than a series of short polls.',
        type: 'number',
      },
    },
    required: ['command'],
    type: 'object',
  },
};

export const getCommandOutputApi: LobeChatPluginApi = {
  description:
    'Read the output of a `runCommand` or `execScript` command that was still running when its call returned (the result named its `shell_id`). Returns the output produced since the last read and, once the command has finished, its exit code. Call it again later if the command is still running.',
  name: SkillsApiName.getCommandOutput,
  parameters: {
    properties: {
      shell_id: {
        description: 'The `shell_id` the still-running command result reported.',
        type: 'string',
      },
    },
    required: ['shell_id'],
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

const requiredNoteProperty = {
  description:
    'Required. The internal record for the run that changes this skill next: one short line on why this version exists and what this write adds, e.g. "add the catch-all endpoint probe to recon.sh". It may name files and sections. The user does not see it; what they see is summary.',
  type: 'string',
} as const;

const requiredSummaryProperty = {
  description:
    'Required. The line the user reads in the version history. One plain sentence in the language the user speaks with you (in a run with no user present, the language of the skill description), saying what the skill now does differently for them, e.g. "Closes an issue by itself once its fix is released, instead of asking first". No file, script or section names, no task or issue ids, no names of internal steps: those belong in note.',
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
    description: [
      'Create a new skill for this agent in one call: the SKILL.md instructions as body plus every script, reference or template as files. Publishes version 1. Fails if the agent already has a skill with this name — then update that skill instead.',
      'Before creating, classify what you are writing: an instance of scope an existing skill already covers (update that skill and record the case as an example), a refinement of an existing skill (update it, rewriting the rule so it covers both the old and the new case), or genuinely new. A new skill is the exception — most of what an agent learns is an instance, and that is the normal, correct outcome.',
      'body must end with a "## Self-update" section answering four questions in order: when this skill should change (the observable trigger), where the change is recorded (learnings/LOG.md, seeded for you when you do not pass one), which layer it lands in (structure > lint > rule > style — the strongest one that is actually checkable, never style once the case has occurred twice), and how the change is verified (the script or reference to re-run).',
    ].join('\n\n'),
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
        note: requiredNoteProperty,
        summary: requiredSummaryProperty,
      },
      required: ['name', 'description', 'body', 'summary', 'note'],
      type: 'object',
    },
  },
  {
    description: [
      'Use this to change how the work is done: instructions, scripts, templates. Not for what a run found or did: records, progress, notes and documentation go into documents (createDocument) or a knowledge base, not into a new file of a skill.',
      "Publish the next version of one of this agent's skills (by name or id). Send only what changes: a new body and/or description, files.upsert to add or replace files, files.remove to delete them; everything else is kept. Pass baseVersion from getSkill; your edits are merged onto the latest version, and the call fails as stale only when a newer version changed the same lines, the description, or a file you remove; the answer then says what to redo.",
      'Say which change this is in changeType: generalizing is the default when a rule fired wrong, appending an example is right when the rule already covers the case. An update that only appends a rule without reshaping the old one should be rare — when the rule count keeps growing while hits stay flat, the skill is enumerating cases instead of learning a judgment.',
      'One operation publishes one version: a write based on the version this same operation just published revises that version instead of adding another, so a run that fixes a skill three times leaves one version, not three. summary and note are required on every write: summary tells the user what changed for them, note tells the next run why the version exists.',
    ].join('\n\n'),
    name: SkillsApiName.updateSkill,
    parameters: {
      additionalProperties: false,
      properties: {
        ...targetProperties,
        baseVersion: {
          description:
            'The version your change is based on (from getSkill). If another run published a newer version, your change is merged onto it; only edits to the same lines are refused, with the latest text to redo them on.',
          type: 'integer',
        },
        body: {
          description:
            'New SKILL.md body (Markdown, no frontmatter). Omit to keep the current one.',
          type: 'string',
        },
        changeType: {
          description:
            'Which change this is. generalize: rewrite a rule so it covers both the old and the new case — the default when a rule fired wrong. example: append a case an existing rule already covers, adding no rule. correct: fix instructions that were wrong or unverifiable. Recorded in the version note; not enforced.',
          enum: [...SKILL_CHANGE_TYPES],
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
              description:
                'Files to add, or to replace by path, with their full content. Only files the instructions use; never one per run or finding.',
              items: fileSchema,
              type: 'array',
            },
          },
          type: 'object',
        },
        note: requiredNoteProperty,
        summary: requiredSummaryProperty,
      },
      required: ['summary', 'note'],
      type: 'object',
    },
  },
];

export const manifestMeta = {
  avatar: '🛠️',
  description: "Activate and use reusable skill packages, and write this agent's own skills",
  title: 'Skills',
};
