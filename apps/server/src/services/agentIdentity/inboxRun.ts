import { AgentAccountIdentifier } from '@lobechat/builtin-tool-agent-account';

/** QStash callback that reports an inbox-woken run once it completes. */
export const INBOX_REPORT_WEBHOOK = '/api/agent/webhooks/inbox-report';

/**
 * A woken run has nobody watching it, so it must end rather than park on an approval: a parked
 * segment would settle this report's hook with no answer, and its continuation would not carry it.
 * A call that needs the owner comes back to the agent as refused.
 */
export const INBOX_RUN_INTERVENTION = { approvalMode: 'headless' } as const;

/**
 * The only tools a mail-woken run gets: its own mailbox. Whoever wrote the mail is steering this
 * run, and headless auto-runs every call that merely `required` approval, so any other tool would
 * be theirs to use: a web fetch carries the owner's data out, a connector acts as the owner.
 * Exclusive also keeps out default tools and anything the activator could load mid-run.
 */
export const INBOX_RUN_PLUGIN_IDS = [AgentAccountIdentifier];
