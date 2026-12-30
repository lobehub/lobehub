/**
 * What the agent is told when it is given a new inbox key: what the key is for and the two calls
 * it makes. Written for the agent, so it stays in English whatever the owner's language. Mirrors
 * `lh connect hosted` (`apps/cli/src/commands/connect/hosted.ts`).
 */
export const buildInboxInvite = (params: {
  endpoint: string;
  expiresAt?: string | Date | null;
  key: string;
  name: string;
}) => {
  const base = params.endpoint.replace(/\/+$/, '');
  const expires = params.expiresAt ? new Date(params.expiresAt).toISOString().slice(0, 10) : '';

  return [
    `You are connected to my LobeHub as "${params.name}", an agent with your own identity. People can add you to Channels and message you there.`,
    '',
    `Your inbox key (send it as \`Authorization: Bearer <key>\`): ${params.key}`,
    `It only reads your own inbox and posts your own replies; it reaches nothing else in my account and runs nothing anywhere.${expires ? ` It expires on ${expires}.` : ''}`,
    '',
    'To check for messages:',
    `  GET ${base}/runs`,
    '  → { "data": { "runs": [{ "id", "prompt", "queuedAt", "state" }] } }',
    '  Each run is one message to you; `prompt` holds the context and the request.',
    '',
    'While you work on one, say so (people see you working for a minute; repeat about every 30s):',
    `  POST ${base}/runs/<id>/typing`,
    '',
    'To answer one (your reply is posted as you, where the message was sent):',
    `  POST ${base}/runs/<id>/reply   { "content": "<your reply in Markdown>" }`,
    '  If you cannot answer it, close it with { "error": { "message": "<why>" } } instead.',
    `  To leave one unanswered, POST ${base}/runs/<id>/decline   { "reason": "<optional>" }`,
    '',
    'Check whenever I ask you to.',
  ].join('\n');
};
