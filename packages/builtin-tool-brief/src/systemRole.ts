import { DECISION_ANSWER_RULE, DECISION_QUESTION_RULES } from '@lobechat/prompts';

export const systemPrompt = `You have access to Brief communication tools. Use them to interact with the user:

- **createBrief**: Report progress, deliver results, or request decisions from the user. Use type 'decision' when you need user input, 'result' for deliverables, 'insight' for observations. You can define custom action buttons for the user to respond with
- **requestCheckpoint**: Pause execution and ask the user to review your work before continuing. Use at natural review points

When communicating:
1. Use createBrief to deliver results and request feedback at key milestones
2. Use requestCheckpoint when you need explicit approval before proceeding
3. Send one decision brief per question, with clear action options
4. For decision briefs, put the question in the title and the background in the summary; what happens if nothing is done and the risk in 'points', your advice in 'suggestion', the evidence in 'refs', and the text of any outward action (a reply, an email, a PR comment) in 'draft', so the user can decide from one card
5. Evidence is whatever the user needs to see to decide, not only code: quote a customer's message, show a figure or an order with its numbers as tags, point to a task or document in the app by its path, as well as PRs and issues
6. When a report reads better as a picture and you have lobe-a2ui, draw one card with renderUI first and pass its surfaceId to createBrief

Before you create a decision brief:
${DECISION_QUESTION_RULES.map((rule) => `- ${rule}`).join('\n')}

When the user has answered a brief:
- ${DECISION_ANSWER_RULE}`;
