const content = `# lh skill - Skill Management

Manage agent skills (reusable prompt+resource bundles).

## Subcommands

- \`lh skill list [--source <builtin|market|user>]\` - List skills
- \`lh skill view <id>\` - View skill details
- \`lh skill create -n <name> -d <description> -c <content>\` - Create user skill
- \`lh skill edit <id> [-c <content>] [-n <name>] [-d <description>]\` - Update skill
- \`lh skill delete <id> [--yes]\` - Delete skill
- \`lh skill search <query>\` - Search skills
- \`lh skill install <source> [--branch <b>]\` - Install from GitHub/URL/marketplace
- \`lh skill resources <id>\` - List skill resource files
- \`lh skill read-resource <id> <path>\` - Read a skill resource file

## Sync with the skill folders on this computer

- \`lh skill status\` - Compare the skills on this computer with the library, and show which agents have each: Claude Code, Codex, Cursor, Gemini CLI
- \`lh skill push [skills...] [--all] [-m <note>] [--force]\` - Upload skills, by name or folder; each change is a new version
- \`lh skill pull [skills...] [--all] [--force] [--agent <id>]\` - Download skills to \`~/.lobehub/skills\`, linked into \`~/.agents/skills\` and Claude Code, or only into the agents named with \`--agent\` (\`claude-code\`, \`codex\`, \`cursor\`, \`gemini-cli\`)
- \`lh skill link <skills...> --agent <id>\` - Give skills to an agent on this computer; downloads the ones it does not have
- \`lh skill unlink <skills...> --agent <id>\` - Take skills away from one agent; the skill itself and the other agents keep them
- \`lh skill remove <skills...>\` - Remove skills from this computer, by name, or by folder when several share a name; the folders move to \`~/.lobehub/skill-backups\` and the library keeps the skill (\`lh skill delete <id>\` removes it there)
- \`lh skill sync [--include-new]\` - Bring every skill that was pushed or pulled before up to date, both ways; \`--include-new\` also downloads library skills this computer never had

\`--dry-run\` shows what would happen and \`--json\` prints the result of each skill. Exit code 1 means a skill needs a decision: on a conflict ask the user which side to keep before using \`--force\`. Never pass \`--allow-secrets\` unless the user confirms the file holds no real key.

## Tips

- \`create\`, \`edit\`, \`install\`, \`push\` and \`view\` print the skill's page (\`url\` in \`--json\`, also in \`list\` and \`search\`). When you tell the user about a skill, link it by its readable name with that URL, \`[Title](url)\`, which opens the skill; its slug in backticks opens nothing
- Skills can be installed from GitHub repos, URLs, or the marketplace
- Use \`resources\` and \`read-resource\` to inspect skill reference files
`;

export default content;
