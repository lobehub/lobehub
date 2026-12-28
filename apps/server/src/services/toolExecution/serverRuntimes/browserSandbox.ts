import { createHash, randomUUID } from 'node:crypto';

import {
  BrowserApiName,
  BrowserSignInApiName,
  type BrowserSignInArgs,
} from '@lobechat/builtin-tool-browser';
import type { ISandboxService } from '@lobechat/builtin-tool-cloud-sandbox';
import { type AgentBrowserExec, runAgentBrowserCall } from '@lobechat/device-control/agent-browser';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';
import debug from 'debug';

import { type BrowserSignIns, getBrowserSignIns } from '@/business/server/browserSignIn';
import { normalizeSandboxCommandResult } from '@/server/services/sandbox';

import { openConversationSandbox, type SandboxToolContext } from './conversationSandbox';

const log = debug('lobe-server:browser-sandbox');

/** On the sandbox's own disk: a working directory can be a drive other sandboxes mount too. */
const BROWSER_DIR = '/tmp/lobe-browser';

/** A page nobody works on is closed, so an idle conversation does not keep a browser running. */
const IDLE_CLOSE_MS = 10 * 60_000;

/** Below the tool call's own limit of 120 s, so a page that hangs is reported by agent-browser. */
const COMMAND_TIMEOUT_MS = 90_000;

/** Exit codes of the scripts below, apart from those of agent-browser and the shell. */
const EXIT_NOT_RUNNING = 97;
const EXIT_COMMAND_NOT_FOUND = 127;
const EXIT_MARK = 'lobe-exit:';

const quote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

/** Every message is read by the model: what failed and what to do next. */
const failure = (message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { message, type: 'BrowserSandboxError' },
  success: false,
});

/** The browser of one person in one conversation's sandbox. */
class SandboxBrowser {
  private readonly session: string;
  /** Holds the version of the sign-ins the running browser was started with. */
  private readonly versionFile: string;
  /** Loading the saved sign-ins failed, so the page just opened is signed out. */
  signInsMissing = false;

  constructor(
    private readonly sandbox: ISandboxService,
    private readonly signIns: BrowserSignIns | undefined,
    { topicId, userId }: { topicId: string; userId: string },
  ) {
    // Members of a workspace can work in one conversation: each has a browser of their own.
    this.session = createHash('sha256')
      .update(JSON.stringify([userId, topicId]))
      .digest('hex')
      .slice(0, 16);
    this.versionFile = `${BROWSER_DIR}/${this.session}.sign-ins`;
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

  /**
   * Opens a page. The browser is started when it is not running, and started again when the user
   * signed in or out of a site since.
   */
  open: AgentBrowserExec = async (_session, commands) => {
    const url = commands[0]?.[1] ?? '';
    let version: string | undefined;
    let known = true;
    try {
      version = await this.signIns?.version();
    } catch (error) {
      // Keep the browser that runs; a new one starts signed out.
      known = false;
      log('reading the saved sign-ins failed: %O', error);
    }

    const current = known
      ? `[ "$(cat ${this.versionFile} 2>/dev/null)" = ${quote(version ?? '')} ]`
      : 'true';
    const result = await this.run(
      [
        `if ! { ${this.running} && ${current}; }; then`,
        version ? `  exit ${EXIT_NOT_RUNNING}` : `  ${this.close}`,
        'fi',
        this.batch(commands),
      ].join('\n'),
    );
    if (!version || result.exitCode !== EXIT_NOT_RUNNING) return this.output(result);

    const stateFile = `${BROWSER_DIR}/${this.session}-${randomUUID()}.json`;
    let state = '';
    try {
      await this.signIns!.writeState({
        origin: new URL(url).origin,
        path: stateFile,
        run: this.run,
      });
      state = `--state ${stateFile}`;
    } catch (error) {
      this.signInsMissing = true;
      log('loading the saved sign-ins failed: %O', error);
    }
    return this.output(
      await this.run(
        [
          this.close,
          // Also when loading failed: trying again on every page would close the one in use.
          `printf '%s' ${quote(version)} > ${this.versionFile}`,
          this.batch(commands, state),
          'code=$?',
          `rm -f ${stateFile}`,
          'exit $code',
        ].join('\n'),
      ),
    );
  };

  stop = async () => {
    await this.run(this.close);
  };

  private get running() {
    return `agent-browser session list --json | grep -qF ${quote(`"${this.session}"`)}`;
  }

  /** Also right when nothing runs. */
  private get close() {
    return `agent-browser --session ${this.session} close >/dev/null 2>&1; rm -f ${this.versionFile}`;
  }

  /** agent-browser takes the commands on stdin, so no page text is ever read by the shell. */
  private batch = (commands: string[][], flags = '') =>
    `printf '%s' ${quote(JSON.stringify(commands))} | ` +
    `agent-browser ${flags} --session ${this.session} --json batch --bail`;

  private output = ({ exitCode, output, stderr }: Awaited<ReturnType<SandboxBrowser['run']>>) => {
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
    return failure('The screenshot was taken but could not be stored. Try again, or use snapshot.');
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

/**
 * `lobe-browser` for a run without a device: every call runs agent-browser in the conversation's
 * sandbox, with the same mapping and results as `lh connect` on a device.
 */
export const createSandboxBrowserRuntime = (context: SandboxToolContext) => {
  const connect = async () => {
    const { sandbox, workspaceId } = await openConversationSandbox(context);
    // A run that answers someone else never carries the sign-ins of the person it belongs to.
    const signIns = context.answersSomeoneElse
      ? undefined
      : await getBrowserSignIns({
          topicId: context.topicId,
          userId: context.userId,
          workspaceId,
        });
    return { browser: new SandboxBrowser(sandbox, signIns, context), sandbox, signIns };
  };

  const callPage = async (
    apiName: string,
    args: Record<string, unknown>,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const { browser, sandbox } = await connect();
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
    if (!success) return failure(error || 'The page action failed');
    if (apiName === BrowserApiName.screenshot)
      return storeScreenshot(sandbox, screenshotPath, state ?? {});
    return {
      content: browser.signInsMissing
        ? `${content}\nThe saved sign-ins could not be loaded, so this browser is signed out of every site for now. Tell the user if the task needs their account.`
        : content,
      state,
      success,
    };
  };

  const withSignIns = async (
    call: (parts: { browser: SandboxBrowser; signIns: BrowserSignIns }) => Promise<string>,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const { browser, signIns } = await connect();
    if (!signIns)
      return failure(
        'Signing in to sites is not available in this conversation. Continue without it.',
      );
    return { content: await call({ browser, signIns }), success: true };
  };

  const guard =
    <Args extends unknown[]>(call: (...args: Args) => Promise<BuiltinServerRuntimeOutput>) =>
    async (...args: Args): Promise<BuiltinServerRuntimeOutput> => {
      try {
        return await call(...args);
      } catch (error) {
        return failure(error instanceof Error ? error.message : 'The browser call failed');
      }
    };

  return {
    ...Object.fromEntries(
      Object.values(BrowserApiName).map((apiName) => [
        apiName,
        guard((args?: Record<string, unknown>) => callPage(apiName, args ?? {})),
      ]),
    ),
    [BrowserSignInApiName.forgetSignIns]: guard(() =>
      withSignIns(async ({ browser, signIns }) => {
        await signIns.forget();
        await browser.stop();
        return 'The browser is signed out of every site.';
      }),
    ),
    // Runs once the user has confirmed on the card, where they signed in themselves.
    [BrowserSignInApiName.signIn]: guard(({ url }: BrowserSignInArgs) =>
      withSignIns(async ({ signIns }) => {
        await signIns.finish(url);
        return `The user confirmed they are done at ${url}, and the sign-in was saved. Navigate to the page again and check that you are signed in.`;
      }),
    ),
  };
};
