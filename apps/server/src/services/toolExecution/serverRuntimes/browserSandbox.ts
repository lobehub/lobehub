import { createHash, randomUUID } from 'node:crypto';

import { BrowserApiName } from '@lobechat/builtin-tool-browser';
import type { ISandboxService } from '@lobechat/builtin-tool-cloud-sandbox';
import { type AgentBrowserExec, runAgentBrowserCall } from '@lobechat/device-control/agent-browser';
import { type BuiltinServerRuntimeOutput, usesSandboxBrowser } from '@lobechat/types';

import { normalizeSandboxCommandResult } from '@/server/services/sandbox';

import type { ToolExecutionContext } from '../types';
import { openConversationSandbox, type SandboxToolContext } from './conversationSandbox';

/** On the sandbox's own disk: a working directory can be a drive other sandboxes mount too. */
export const BROWSER_DIR = '/tmp/lobe-browser';

/** A page nobody works on is closed, so an idle conversation does not keep a browser running. */
const IDLE_CLOSE_MS = 10 * 60_000;

/** Below the tool call's own limit of 120 s, so a page that hangs is reported by agent-browser. */
const COMMAND_TIMEOUT_MS = 90_000;

/** Exit codes of the scripts below, apart from those of agent-browser and the shell. */
export const EXIT_NOT_RUNNING = 97;
const EXIT_COMMAND_NOT_FOUND = 127;
const EXIT_MARK = 'lobe-exit:';

export const quote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

/** Every message is read by the model: what failed and what to do next. */
export const browserFailure = (message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { message, type: 'BrowserSandboxError' },
  success: false,
});

/** The browser of one person in one conversation's sandbox. */
export class SandboxBrowser {
  protected readonly session: string;

  constructor(
    protected readonly sandbox: ISandboxService,
    { topicId, userId }: { topicId: string; userId: string },
  ) {
    // Members of a workspace can work in one conversation: each has a browser of their own.
    this.session = createHash('sha256')
      .update(JSON.stringify([userId, topicId]))
      .digest('hex')
      .slice(0, 16);
  }

  /** Every command needs the same settings: agent-browser starts over when they change. */
  run = async (command: string): Promise<{ exitCode?: number; output: string; stderr: string }> => {
    const { output, stderr = '' } = normalizeSandboxCommandResult(
      await this.sandbox.callTool('runCommand', {
        command: [
          '(',
          `export AGENT_BROWSER_SOCKET_DIR=${BROWSER_DIR} AGENT_BROWSER_IDLE_TIMEOUT_MS=${IDLE_CLOSE_MS}`,
          `mkdir -p -m 700 ${BROWSER_DIR}`,
          command,
          ')',
          // A command that fails comes back without its exit code, so this one never does.
          `printf '\\n${EXIT_MARK}%s' $?`,
        ].join('\n'),
        timeout: COMMAND_TIMEOUT_MS,
      }),
    );
    const mark = output.lastIndexOf(EXIT_MARK);
    // Without it the command was cut off, or the sandbox could not run it at all.
    if (mark < 0) return { output, stderr };
    return {
      exitCode: Number.parseInt(output.slice(mark + EXIT_MARK.length), 10),
      output: output.slice(0, mark),
      stderr,
    };
  };

  /** Runs the commands on the open page. */
  exec: AgentBrowserExec = async (_session, commands) => {
    const result = await this.run(
      `${this.running} || exit ${EXIT_NOT_RUNNING}\n${this.batch(commands)}`,
    );
    if (result.exitCode === EXIT_NOT_RUNNING)
      throw new Error(
        'No page is open: the browser was closed after a break. Navigate to the page first.',
      );
    return this.output(result);
  };

  /** Opens a page. The browser starts with it when it is not running. */
  open: AgentBrowserExec = async (_session, commands) =>
    this.output(await this.run(this.batch(commands)));

  protected get running() {
    return `agent-browser session list --json | grep -qF ${quote(`"${this.session}"`)}`;
  }

  /** agent-browser takes the commands on stdin, so no page text is ever read by the shell. */
  protected batch = (commands: string[][], flags = '') =>
    `printf '%s' ${quote(JSON.stringify(commands))} | ` +
    `agent-browser ${flags} --session ${this.session} --json batch --bail`;

  protected output = ({ exitCode, output, stderr }: Awaited<ReturnType<SandboxBrowser['run']>>) => {
    const text = output.trim();
    // One entry per command, also when one of them failed.
    if (text.startsWith('[')) return text;

    if (exitCode === EXIT_COMMAND_NOT_FOUND)
      throw new Error(
        'The sandbox of this conversation has no browser (agent-browser) installed. Continue without it.',
      );
    let reason = stderr.trim() || text;
    try {
      reason = JSON.parse(text).error || reason;
    } catch {
      // Not JSON: what was printed is the reason.
    }
    throw new Error(
      exitCode === undefined
        ? `The browser did not answer in time. Try again, or open another page.${text && ` (${text.slice(0, 200)})`}`
        : `The browser did not run: ${reason.slice(0, 300) || 'no output'}`,
    );
  };
}

/** The image goes from the sandbox straight to storage, never through a command's output. */
const storeScreenshot = async (
  sandbox: ISandboxService,
  path: string,
  { height, width }: { height?: number; width?: number },
): Promise<BuiltinServerRuntimeOutput> => {
  const file = await sandbox.exportAndUploadFile(path, `browser-screenshot-${Date.now()}.png`);
  if (!file.success || !file.url)
    return browserFailure(
      'The screenshot was taken but could not be stored. Try again, or use snapshot.',
    );
  return {
    content: `Screenshot captured and stored as file ${file.fileId}. Cite that id when a tool asks for a fileId.`,
    state: {
      height,
      images: [{ fileId: file.fileId, mediaType: 'image/png', url: file.url }],
      url: file.url,
      width,
    },
    success: true,
  };
};

/** The run has none of the user's machines, so its browser is the one of its own sandbox. */
export const usesBrowserOfSandbox = (
  context: ToolExecutionContext,
): context is SandboxToolContext =>
  !context.activeDeviceId &&
  !context.agentShareVisitor &&
  !!context.executionPlan &&
  usesSandboxBrowser(context.executionPlan) &&
  !!context.serverDB &&
  !!context.topicId &&
  !!context.userId;

type OpenedSandbox = Awaited<ReturnType<typeof openConversationSandbox>>;

/**
 * `builtin-browser` for a run without a device: every call runs agent-browser in the conversation's
 * sandbox, with the same mapping and results as `lh connect` on a device.
 */
export const createSandboxBrowserRuntime = (
  context: SandboxToolContext,
  createBrowser: (opened: OpenedSandbox) => Promise<SandboxBrowser> | SandboxBrowser = ({
    sandbox,
  }) => new SandboxBrowser(sandbox, context),
) => {
  const callPage = async (
    apiName: string,
    args: Record<string, unknown>,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const opened = await openConversationSandbox(context);
    const { sandbox } = opened;
    const browser = await createBrowser(opened);
    const screenshotPath = `${BROWSER_DIR}/${randomUUID()}.png`;
    const { content, error, state, success } = await runAgentBrowserCall(apiName, args, {
      exec: apiName === BrowserApiName.navigate ? browser.open : browser.exec,
      platform: 'linux',
      // Enough to read the image's size.
      readFile: async (path) => {
        const { output } = await browser.run(`head -c 32 ${quote(path)} | base64`);
        return Uint8Array.from(Buffer.from(output.trim(), 'base64'));
      },
      screenshotPath,
    });
    if (!success) return browserFailure(error || 'The page action failed');
    if (apiName === BrowserApiName.screenshot)
      return storeScreenshot(sandbox, screenshotPath, state ?? {});
    return { content, state, success };
  };

  const call = async (apiName: string, args: Record<string, unknown>) => {
    try {
      return await callPage(apiName, args);
    } catch (error) {
      return browserFailure(error instanceof Error ? error.message : 'The browser call failed');
    }
  };

  return Object.fromEntries(
    Object.values(BrowserApiName).map((apiName) => [
      apiName,
      (args?: Record<string, unknown>) => call(apiName, args ?? {}),
    ]),
  );
};
