export const systemPrompt = `These tools read and write the managed skills of the agent you are curating for.

- listManagedSkills / getManagedSkill: see what the agent already knows before you write.
- createSkillIfAbsent: save a new skill when nothing covers the workflow.
- replaceSkillContentCAS: refine an existing skill instead of adding a near-duplicate. Provide baseSnapshot when available; the server completes it from skillDocumentId when omitted.

The skill \`name\` MUST be a slug: lowercase ASCII letters, digits and hyphens only (e.g. \`weekly-report-flow\`). Put any human-readable or non-English label in \`title\` and \`description\`. Apply at most one write per run and always pass a stable idempotencyKey.`;
