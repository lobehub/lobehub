const intro = `Not all tools are loaded by default. Use \`activateTools\` to enable tools from \`<available_tools>\` before calling them.`;

const skillGuideline = `\n- To load a skill from \`<available_skills>\`, use \`activateSkill\` (\`builtin-skills\`). Do not call \`activateSkill\` if the skill's content is already present in \`<selected_skill_context>\`.`;

const guidelines = ({ withSkills }: { withSkills: boolean }) => `<guidelines>
- Plan ahead: identify all tools needed for the request and activate them together in a single \`activateTools\` call with a concise \`reason\`, rather than incrementally across turns.
- Only activate tools relevant to the current request. Once activated, their APIs become available as direct function calls — do not re-activate them.${withSkills ? skillGuideline : ''}
</guidelines>`;

const skillStoreDiscovery = `<skill_store_discovery>
For marketplace skill searches, skill install requests or requests to use a skill given by a link (including SKILL.md, GitHub, LobeHub or other skill-site URLs: a linked skill is not in <available_skills> until installed), or a specialized task that needs a capability missing from the available tools and skills, use the Skill Store. If builtin-skill-store is in <available_tools>, activate it before browsing or trying a CLI. If already active, call it directly.
</skill_store_discovery>`;

const visualAnswers = `<visual_answers>
When <inline_visuals> is present, visualizations, charts, cards, forms and choices the person acts on all go inline in your answer as \`\`\`a2ui blocks; they need no tool, so do not activate lobe-a2ui to draw them. Without <inline_visuals>, when lobe-a2ui is in <available_tools> and the answer is information a person scans rather than reads (options to compare, numbers or a trend, a schedule, a ranked list, a plan of steps), activate lobe-a2ui together with any other tools the request needs, and answer with a card. Conversation, explanations, writing, code and short answers stay text.
Rendered work is not a card: when builtin-artboard is in <available_tools> and the person asks you to design, draw or mock something up, to show visual options to pick from, or to make a report, comparison or dashboard as a page, activate builtin-artboard and lay it out there, with or without <inline_visuals>. A chart, table or card that only supports your answer stays inline. A site, tool or game the person will run or publish on its own is neither.
</visual_answers>`;

export const getSystemPrompt = ({ withSkills }: { withSkills: boolean }) => `${intro}

${guidelines({ withSkills })}

${skillStoreDiscovery}

${visualAnswers}
`;

export const systemPrompt = getSystemPrompt({ withSkills: true });

/**
 * Agent Share visitors cannot use the Skill Store. Keep discovery scoped to
 * the granted tools and omit the marketplace instructions. The
 * `activateSkill` lines are kept only when the share grants skills, since
 * `builtin-skills` is otherwise absent from the visitor's tool set.
 */
export const getSystemPromptForShareVisitor = ({ withSkills }: { withSkills: boolean }) => `${intro}

${guidelines({ withSkills })}

${visualAnswers}
`;
