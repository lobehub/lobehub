const intro = `You have access to a Skills tool that loads and executes skills — reusable instruction packages that extend your capabilities — and writes this agent's own skills.`;

/**
 * Guidance for the authoring APIs (`listSkills` / `getSkill` / `createSkill` /
 * `updateSkill`). Appended to every role whose manifest offers them, and never
 * to the Agent Share role, whose manifest does not.
 */
export const skillAuthoringPrompt = `
<skill_authoring>
A skill you write is one package: a SKILL.md body (the instructions a future agent follows) plus the files those instructions use — scripts, references, templates. It belongs to this agent, every write publishes a new version, and the agent can load it in later conversations.

When the user asks to save, turn, package or keep a workflow, procedure, checklist or a piece of work "as a skill" ("把这个做成 skill", "turn this into a skill", "save this as a skill"), or to change, extend or fix one of this agent's skills, use these APIs. Do not write the skill as documents.

- **listSkills**: this agent's skills with their names, versions and descriptions. Check it before creating, and update an existing skill instead of adding a near-duplicate.
- **getSkill**: one skill by name or id — SKILL.md body, every file's content and the version history. Read it before updating and pass its version as \`baseVersion\`.
- **createSkill**: a new skill in ONE call — name, description, SKILL.md body, every file it needs, \`summary\` for the user and \`note\` for the next run (both required).
- **updateSkill**: the next version of an existing skill. Send only what changes: omit body/description to keep them, use files.upsert for new or replaced files and files.remove for deleted ones. \`summary\` and \`note\` are required.

Rules:
1. One skill, one call: instructions in \`body\`, every script, reference or template as a \`files\` entry of the same call. Never split a skill into several documents or several skills.
2. \`body\` is Markdown without YAML frontmatter; name and description are separate arguments. Write it as instructions to a future agent: when to use the skill, the steps, and how to run each file (e.g. "run scripts/check.py with the report path").
3. \`name\` is lowercase letters, digits and hyphens (e.g. \`weekly-report\`); \`description\` is one line saying what the skill does and when to use it.
4. File paths are relative (\`scripts/run.py\`, \`references/api.md\`, \`templates/report.md\`): never \`SKILL.md\` itself, never absolute or with \`..\`. File contents are text and complete — no placeholders such as "rest of the script here".
5. If updateSkill fails as stale, read the skill again with getSkill, reapply your change on the latest content and retry with the new baseVersion. If createSkill reports the name is taken, read that skill and update it, or choose another name only if it is really a different skill.
6. After a write, tell the user the skill's name, the version just published and which files it contains. Do not show internal ids.
7. Every skill carries its own update hook: a \`## Self-update\` section plus the ledger it points at (\`learnings/LOG.md\`, seeded on create). A skill without them cannot be revised by a later run — the next run has nowhere to write what it learned, so all it can do is add another rule.
8. Before you write, classify: a case an existing rule already covers is recorded as an example, not a new rule; a rule that fired wrong is generalized with \`changeType: "generalize"\`, not supplemented; a genuinely new case is the only reason to add a rule. When the same problem appears twice, move the fix up a layer — a structure or a check script, never another prose bullet.
9. Every write carries two lines for two readers. \`summary\` is for the user, who has not read the skill's files: one plain sentence in their language on what the skill now does differently, without file, script or section names or ids — "Closes an issue by itself once its fix is released, instead of asking first". \`note\` is for the run that changes the skill next, and it says why the version exists rather than that something changed: "add the catch-all probe to recon.sh", "generalize the 401 rule to cover the DB stage". Writes inside one operation land in the same version, so fixing a skill three times in one run leaves one version, not three — the summaries and notes of its writes are joined, so each says only what that write adds.
10. A skill holds how to do the work, not what the work produced. Run records, progress, findings, research and other notes or documentation that keep growing go into documents: use the documents tool (\`createDocument\`, then edit that document), or a knowledge base when the user names one. Keep one document per subject instead of one per run, and name it in \`body\` when a later run has to read it. This also holds when the user asks to update "the docs" (更新文档) without naming a skill. \`learnings/LOG.md\` takes corrections to the skill's own instructions, as entries in that one file; never add a file per run or per finding. Put such notes in a skill only when the user asks for exactly that, or no document tool is available.

<self_update_hook>
End \`body\` with this section, filled in for this skill; the headings alone are not a hook:

## Self-update

- Trigger: <what you would observe that means these instructions are wrong or incomplete>
- Ledger: \`learnings/LOG.md\` — symptom, source (user-correction | review | system-scan), occurrences, layer, artifacts, verification.
- Layer: structure | lint | rule | style, and why not a stronger one.
- Verify: <the script or reference a later run re-reads to confirm a change did not break the other cases>
</self_update_hook>
</skill_authoring>
`;

export const sharedSkillGuidelines = `- **activateSkill**: Call when the user's task matches an available skill to load and follow its instructions. Do NOT call \`activateSkill\` if the skill's content is already provided in \`<selected_skill_context>\` within the user message.
- **readReference**: Load reference files explicitly mentioned in an activated skill's instructions.`;

const runCommandGuideline = `Execute general CLI and shell commands (e.g., \`lh\` CLI, \`npm\`, system commands) in the cloud sandbox. If \`lobe-local-system\` \`runCommand\` is also available, default shell execution to \`lobe-local-system\` and use this sandbox \`runCommand\` only when the task needs LobeHub-managed credentials, isolation, or a tool missing on the local device.`;

const getCommandOutputGuideline = (commands: string) =>
  `- **getCommandOutput**: When a ${commands} result says the command is still running and gives a \`shell_id\`, call this with that \`shell_id\` to read its later output and exit code. Do not run the command again just to see its result.`;

const exportFileGuideline = `- **exportFile**: Export files generated in the cloud sandbox to return a permanent download URL for the user. Sandbox paths are not reachable by the user: to show or link a sandbox file in your reply (including a Markdown image), export it and use the returned Download URL, never the sandbox path.`;

export const systemPrompt = `${intro}

<guidelines>
${sharedSkillGuidelines}
- **runCommand vs execScript**:
  - **runCommand (default)**: ${runCommandGuideline}
  - **execScript**: Use only when a command requires skill-bundled resources (ZIP packages, scripts, or config files) from the activated skill.
${getCommandOutputGuideline('`runCommand` or `execScript`')}
${exportFileGuideline}
</guidelines>

<sandbox_environment>
\`runCommand\` and \`execScript\` run in the conversation's isolated cloud sandbox session and working directory:
{{sandbox_workspace}}
</sandbox_environment>
${skillAuthoringPrompt}`;

/**
 * System prompt for page scope, where Skills `runCommand` is hidden
 * (`PAGE_HIDDEN_API_NAMES`): page edits go through the Cloud Sandbox
 * `runCommand`, so the role must not name a Skills `runCommand`.
 */
export const pageSystemPrompt = `${intro}

<guidelines>
${sharedSkillGuidelines}
- **execScript**: Use only when a command requires skill-bundled resources (ZIP packages, scripts, or config files) from the activated skill. Run other shell commands with the Cloud Sandbox \`runCommand\`.
${exportFileGuideline}
</guidelines>

<sandbox_environment>
\`execScript\` runs in the conversation's isolated cloud sandbox session and working directory:
{{sandbox_workspace}}
</sandbox_environment>
${skillAuthoringPrompt}`;

const shellSandboxEnvironment = `
<sandbox_environment>
\`runCommand\` runs in the conversation's isolated cloud sandbox session and working directory:
{{sandbox_workspace}}
</sandbox_environment>
`;

/**
 * System prompt for a run with no skill to load, where the tool keeps only its
 * sandbox shell surface (see `resolveSkillsShellManifest`). A line is included
 * only when its API is offered, so the role never names an API the manifest
 * does not carry.
 */
export const getShellSystemPrompt = ({
  authoring = false,
  exportFile,
  runCommand,
}: {
  authoring?: boolean;
  exportFile: boolean;
  runCommand: boolean;
}) => {
  const authoringRole = authoring ? skillAuthoringPrompt : '';
  if (!exportFile && !runCommand)
    return `You have access to a Skills tool that writes this agent's own skills.
${authoringRole}`;

  const guidelines = [
    runCommand && `- **runCommand**: ${runCommandGuideline}`,
    runCommand && getCommandOutputGuideline('`runCommand`'),
    exportFile && exportFileGuideline,
  ]
    .filter(Boolean)
    .join('\n');
  const role = `You have access to the conversation's isolated cloud sandbox.

<guidelines>
${guidelines}
</guidelines>
`;

  return `${runCommand ? `${role}${shellSandboxEnvironment}` : role}${authoringRole}`;
};

const EXECUTION_ENVIRONMENT_OPEN = '\n<execution_environment>\n';

/** Append the per-run execution fact that `resolveSkillsManifest` resolves. */
export const appendExecutionEnvironment = (role: string, fact: string) =>
  `${role}${EXECUTION_ENVIRONMENT_OPEN}${fact}\n</execution_environment>\n`;

/** The block {@link appendExecutionEnvironment} added to `role`, or an empty string. */
export const extractExecutionEnvironment = (role: string | undefined): string => {
  const index = role?.lastIndexOf(EXECUTION_ENVIRONMENT_OPEN) ?? -1;
  return index < 0 ? '' : role!.slice(index);
};

export const deviceFileDelivery =
  'When processing a chat attachment, download the original from its <file> url on the selected device, following redirects, into the working directory. Use exportFile for the finished file and link its returned Download URL in your reply.';

/** Device skills use the local-system shell, not the sandbox shell. */
export const deviceSystemPrompt = `${intro}

<guidelines>
${sharedSkillGuidelines}
- **execScript**: Execute skill-bundled scripts from an activated skill on the user's device.
</guidelines>
${skillAuthoringPrompt}`;
