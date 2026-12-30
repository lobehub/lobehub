export const wrappedSkillDescription =
  'Scan locally installed AI coding & desktop agents (Codex, Claude Code, Antigravity, Cursor, OpenCode, Windsurf, Grok, Droid, Kimi Code, etc.) for annual usage metadata and generate an interactive tier-list & Wrapped card URL via `lh wrapped` — works with or without a LobeHub account.';

export const wrappedSkillBody = `# Agent Wrapped — Local Agent Annual Scanner

Use this skill when the user wants to rank their locally installed AI coding & desktop agents for the year and generate an interactive tier-list board and single-agent Wrapped card.

## Privacy Guarantee (Metadata-Only)

\`lh wrapped\` strictly collects **aggregate usage metadata only**:
- **Never reads or uploads**: conversation messages, prompts, source code, \`.env\` files, API keys, or auth tokens.
- **Collects only**: which local agent harnesses are installed, a display handle (OS username by default, customizable via \`--handle <name>\`), session counts, active calendar days, late-night session counts (00:00–05:00), file-size token estimates, and model/tool count aggregates.

## Steps

1. Confirm with the user whether they want to publish to get an interactive link (works anonymously without logging in, or merges with LobeHub Cloud agents if already signed in via \`lh login\`) or keep an offline JSON file only.
2. Run the scanner via \`lh\` (or \`npx -y @lobehub/cli\` when \`lh\` is not installed globally):

\`\`\`bash
# Publish directly (works anonymously for non-LobeHub users; auto-merges if signed in)
lh wrapped --year 2026

# Offline scan only (writes local JSON without uploading)
lh wrapped scan --year 2026 --out ./wrapped-local-2026.json

# Publish a previously scanned JSON file
lh wrapped publish --file ./wrapped-local-2026.json
\`\`\`

3. Summarize the top detected local agents (sessions, active days, and untouched shelfware) and return the generated \`/wrapped/s/<id>\` link so the user can customize tiers, toggle privacy masking, and export 2x PNG cards in the browser.
`;
