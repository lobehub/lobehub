import { createClaudeLoginReporter } from './claudeLogins';
import { createCodexLoginReporter } from './codexLogins';

/**
 * The device's login reporters (Codex and Claude Code) behind one handle, so
 * `lh connect` wires a single object into each connection's lifecycle.
 */
export const createLoginReporters = (options: Parameters<typeof createCodexLoginReporter>[0]) => {
  const reporters = [createCodexLoginReporter(options), createClaudeLoginReporter(options)];
  return {
    forget: (workspaceId?: string) => reporters.forEach((r) => r.forget(workspaceId)),
    report: (target: { deviceId: string; workspaceId?: string }) =>
      Promise.all(reporters.map((r) => r.report(target))).then(() => undefined),
    stop: () => reporters.forEach((r) => r.stop()),
  };
};
