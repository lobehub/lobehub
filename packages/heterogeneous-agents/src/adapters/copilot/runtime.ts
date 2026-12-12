import type { HarnessRuntime } from '../runtimeTypes';

/** Prompts run only through the native ACP session, so there is no one-shot launch. */
export class GitHubCopilotRuntime implements HarnessRuntime {}
