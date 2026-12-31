/**
 * The device side of the `lobe-browser` tool on a device without the desktop
 * app's browser panel: each api call becomes one `agent-browser batch` run
 * against a headless browser session keyed by the run's topic.
 *
 * The exec and file reads are injected so the mapping is testable without a
 * browser; `lh connect` supplies the real `agent-browser` process.
 */

import {
  CODE_EDITOR_FOCUSED_SCRIPT,
  codeEditorTypingError,
  countCodeEditors,
  fillCodeEditor,
  formatCodeEditors,
  oldTextUnsupportedError,
  readCodeEditorsScript,
} from './browserCodeEditor';
import {
  browserEditCommandOf,
  browserKeyTypesText,
  DEFAULT_BROWSER_VIEWPORT,
  parseBrowserKey,
  parseBrowserViewport,
} from './browserInput';

/**
 * The name of the browser tool between the server and a device: a device lists it in
 * `supportedTools`, and the server sends calls under it. The tool the model sees is
 * `builtin-browser` (`BrowserIdentifier` in `@lobechat/builtin-tool-browser`); this name must
 * stay, because installed desktop apps and CLIs match it exactly.
 */
export const BROWSER_IDENTIFIER = 'lobe-browser';

/** Matches the desktop `readPage` cap so both devices hand the model the same budget. */
export const READ_PAGE_MAX_CHARS = 12_000;

/**
 * Runs `agent-browser --session <session> --json batch --bail` once with the
 * JSON command list on stdin and resolves its stdout, even on a nonzero exit:
 * a failed step is reported inside the JSON array, not by the exit code alone.
 */
export type AgentBrowserExec = (session: string, commands: string[][]) => Promise<string>;

export interface AgentBrowserCallOptions {
  exec: AgentBrowserExec;
  /** OS of the browser's host, for `ControlOrMeta` and macOS editing shortcuts. */
  platform?: string;
  /** Reads the PNG the `screenshot` step wrote. */
  readFile: (filePath: string) => Promise<Uint8Array>;
  /** Where `screenshot` writes its capture; owned (and cleaned up) by the caller. */
  screenshotPath: string;
}

export interface AgentBrowserCommandContext {
  /** `fill` only: the target is a native `<select>`; see {@link runAgentBrowserCall}. */
  fillsSelect?: boolean;
  /** OS of the browser's host, for `ControlOrMeta` and macOS editing shortcuts. */
  platform?: string;
}

export interface AgentBrowserToolResult {
  content: string;
  error?: string;
  state?: Record<string, unknown>;
  success: boolean;
}

interface BatchStep {
  command: string[];
  error: string | null;
  result: Record<string, unknown> | null;
  success: boolean;
}

/**
 * Session name for a run's browser, matching the desktop's `topic:<topicId>`
 * isolation: every topic drives its own page. agent-browser names sessions on
 * disk, so the id is reduced to a safe charset.
 */
export const agentBrowserSessionName = (topicId: unknown): string => {
  const id = typeof topicId === 'string' ? topicId.replaceAll(/[^\w-]/g, '_') : '';
  return id ? `lobehub-topic-${id}` : 'lobehub-default';
};

/** Model refs come as `e12` (or `@e12`, or `[ref=e12]`); agent-browser wants `@e12`. */
const toRef = (ref: unknown): string => {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('ref is required');
  const id = ref
    .trim()
    .replace(/^\[?ref=/, '')
    .replace(/\]$/, '')
    .replace(/^@/, '');
  if (!/^e\d+$/.test(id))
    throw new Error(`Invalid ref "${ref}"; use a ref from the latest snapshot, e.g. "e12"`);
  return `@${id}`;
};

const toNumber = (value: unknown, name: string): string => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`${name} must be a number`);
  return String(value);
};

const PAGE_INFO: string[][] = [
  ['get', 'title'],
  ['get', 'url'],
];

/**
 * The agent-browser commands for one browser api call. Commands go as argv
 * arrays over stdin, never through a shell or a command string: agent-browser
 * has no `--` terminator, so text like `--headed` would otherwise parse as a flag.
 */
const TAB_APIS = new Set(['closeTab', 'listTabs', 'switchTab']);

export const buildAgentBrowserCommands = (
  apiName: string,
  args: Record<string, unknown>,
  screenshotPath: string,
  { fillsSelect = false, platform = process.platform }: AgentBrowserCommandContext = {},
): string[][] => {
  // The headless browser drives one page per topic; tabs are a desktop panel feature.
  if (
    TAB_APIS.has(apiName) ||
    args.newTab === true ||
    (typeof args.tabId === 'string' && args.tabId !== '' && args.tabId !== 'main')
  ) {
    throw new Error(
      "This device's headless browser has a single page per conversation: tabs (newTab, tabId, listTabs, switchTab, closeTab) are only available in the desktop app. Use navigate on the one page instead.",
    );
  }

  switch (apiName) {
    case 'navigate': {
      const { url } = args;
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
        throw new Error('url must be an absolute http(s) URL');
      }
      return [['open', url]];
    }
    case 'snapshot': {
      return [['snapshot', '-i'], ['eval', readCodeEditorsScript(0)], ...PAGE_INFO];
    }
    case 'click': {
      if (args.ref !== undefined && args.ref !== '')
        return [['click', toRef(args.ref)], ...PAGE_INFO];
      const x = toNumber(args.x, 'x');
      const y = toNumber(args.y, 'y');
      return [['mouse', 'move', x, y], ['mouse', 'down'], ['mouse', 'up'], ...PAGE_INFO];
    }
    case 'fill': {
      if (typeof args.text !== 'string') throw new Error('text is required');
      // `fill` on a native <select> reports success but blanks it; `select`
      // takes the option value or its visible label, as the manifest promises.
      const commands = [[fillsSelect ? 'select' : 'fill', toRef(args.ref), args.text]];
      if (args.submit) commands.push(['press', 'Enter']);
      return commands;
    }
    case 'press': {
      // agent-browser reports success for any key name, pressed or not.
      const combo = parseBrowserKey(args.key, platform);
      const commands = [['press', combo.combo]];
      // Headless Chrome on macOS does not run Meta+A/C/V/X/Z from the key event.
      const editCommand = browserEditCommandOf(combo, platform);
      if (editCommand) {
        commands.push(['eval', `document.execCommand(${JSON.stringify(editCommand)})`]);
      }
      return commands;
    }
    case 'setViewport': {
      const { height, width } = parseBrowserViewport(args) ?? DEFAULT_BROWSER_VIEWPORT;
      return [['set', 'viewport', String(width), String(height)]];
    }
    case 'scroll': {
      return [['mouse', 'wheel', toNumber(args.dy, 'dy'), toNumber(args.dx ?? 0, 'dx')]];
    }
    case 'screenshot': {
      return [['screenshot', screenshotPath]];
    }
    case 'readPage': {
      return [['read'], ['eval', readCodeEditorsScript()], ...PAGE_INFO];
    }
    default: {
      throw new Error(`Browser tool "${apiName}" is not available on this device`);
    }
  }
};

const parseSteps = (stdout: string): BatchStep[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`agent-browser returned unreadable output: ${stdout.slice(0, 500)}`);
  }
  if (!Array.isArray(parsed)) throw new Error('agent-browser returned no batch results');
  return parsed as BatchStep[];
};

/**
 * Whether a ref points at a native `<select>`. agent-browser has no tag query,
 * but `get html` returns the element's inner HTML, which for a select is its
 * `<option>` list and for a text field is empty. A failed lookup falls back
 * to `fill`, whose own step then reports the bad ref.
 */
const isNativeSelect = async (exec: AgentBrowserExec, session: string, ref: unknown) => {
  const [step] = parseSteps(await exec(session, [['get', 'html', toRef(ref)]]));
  const html = step?.success ? step.result?.html : undefined;
  return typeof html === 'string' && /^\s*<(?:option|optgroup)\b/i.test(html);
};

/** PNG IHDR width/height, so the result reports the capture size like the desktop does. */
const pngSize = (bytes: Uint8Array): { height?: number; width?: number } => {
  if (bytes.length < 24) return {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { height: view.getUint32(20), width: view.getUint32(16) };
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x80_00));
  }
  return btoa(binary);
};

/** One `eval` step's value; a failed step throws so the tool call reports it. */
const evaluateStep = async (exec: AgentBrowserExec, session: string, script: string) => {
  const [step] = parseSteps(await exec(session, [['eval', script]]));
  if (!step?.success) throw new Error(step?.error ?? 'agent-browser could not run the page script');
  return step.result?.result;
};

const CODE_INPUT_CLASS = /(?:^|\s)(?:inputarea|native-edit-context)(?:\s|$)/;

/**
 * Routes `fill` on a Monaco input through the editor. A ref that cannot be
 * resolved is left to the regular `fill`, whose step reports the bad ref.
 *
 * The ref's own class decides, not the focused element: `focus` reports success
 * on a heading while focus stays in the editor. For the same reason a regular
 * `fill` on such a ref would type at the editor's caret (`raw=false` became
 * `raw=falonese`), so it is refused.
 */
const fillAgentBrowserCodeEditor = async (
  exec: AgentBrowserExec,
  session: string,
  args: Record<string, unknown>,
  platform: string,
) => {
  const ref = toRef(args.ref);
  const [attr, focused] = parseSteps(
    await exec(session, [
      ['get', 'attr', ref, 'class'],
      ['focus', ref],
    ]),
  );
  if (!attr?.success || !focused?.success) return { handled: false as const };

  const className = attr.result?.value;
  if (typeof className !== 'string' || !CODE_INPUT_CLASS.test(className)) {
    if ((await evaluateStep(exec, session, CODE_EDITOR_FOCUSED_SCRIPT)) === true) {
      throw new Error(
        `${String(args.ref)} is not a text field and focus is still in a code editor, so filling it would type into the code. Nothing changed. Use the code editor's own ref.`,
      );
    }
    return { handled: false as const };
  }

  return fillCodeEditor(
    {
      collapseSelection: async () => {
        await exec(session, [['press', 'ArrowLeft']]);
      },
      evaluate: (script) => evaluateStep(exec, session, script),
      selectAll: async () => {
        await exec(session, [['press', parseBrowserKey('ControlOrMeta+a', platform).combo]]);
      },
    },
    'document.activeElement',
    {
      oldText: typeof args.oldText === 'string' ? args.oldText : undefined,
      submit: !!args.submit,
      text: String(args.text),
    },
  );
};

const pageLabel = (title?: string, url?: string) => `Page: ${title ?? ''} (${url ?? ''})`;

/**
 * Runs one `lobe-browser` api call through agent-browser and returns the same
 * `content` / `state` shape as the desktop client executor, so the server
 * runtime (screenshot upload included) and the chat renders need no branch.
 */
export const runAgentBrowserCall = async (
  apiName: string,
  rawArgs: Record<string, unknown>,
  options: AgentBrowserCallOptions,
): Promise<AgentBrowserToolResult> => {
  try {
    // The server rides the run identity in the args; it is not an api parameter.
    const { __agentId: _agentId, __topicId: topicId, ...args } = rawArgs;
    const session = agentBrowserSessionName(topicId);
    const platform = options.platform ?? process.platform;

    if (apiName === 'press') {
      const combo = parseBrowserKey(args.key, platform);
      if (
        browserKeyTypesText(combo) &&
        (await evaluateStep(options.exec, session, CODE_EDITOR_FOCUSED_SCRIPT)) === true
      ) {
        throw new Error(codeEditorTypingError(combo.combo));
      }
    }

    if (apiName === 'fill' && typeof args.text === 'string') {
      const edit = await fillAgentBrowserCodeEditor(options.exec, session, args, platform);
      if (edit.handled) {
        if (edit.error) throw new Error(edit.error);
        return {
          content: !args.oldText
            ? `Filled ${String(args.ref)} with "${args.text}" and read it back.`
            : `Replaced "${String(args.oldText)}" with "${args.text}" in ${String(args.ref)} and read it back.`,
          success: true,
        };
      }
      // Models that fill in every parameter send an empty oldText for ordinary fields too.
      if (args.oldText) throw new Error(oldTextUnsupportedError(args.ref));
    }

    const commands = buildAgentBrowserCommands(apiName, args, options.screenshotPath, {
      fillsSelect: apiName === 'fill' && (await isNativeSelect(options.exec, session, args.ref)),
      platform,
    });
    const steps = parseSteps(await options.exec(session, commands));

    const failed = steps.find((step) => !step.success);
    if (failed || steps.length < commands.length) {
      throw new Error(failed?.error ?? `agent-browser stopped before ${apiName} finished`);
    }

    const result = (index: number) => steps[index]?.result ?? {};
    const str = (value: unknown) => (typeof value === 'string' ? value : undefined);
    // `get title` / `get url` are the last two steps wherever PAGE_INFO is appended.
    const title = str(result(steps.length - 2).title);
    const url = str(result(steps.length - 1).url);

    switch (apiName) {
      case 'navigate': {
        const opened = result(0);
        const openedTitle = str(opened.title);
        const openedUrl = str(opened.url) ?? String(args.url);
        return {
          content: `Opened ${openedUrl}${openedTitle ? ` — "${openedTitle}"` : ''}.`,
          state: { title: openedTitle, url: openedUrl },
          success: true,
        };
      }
      case 'snapshot': {
        const snapshot = str(result(0).snapshot) ?? '';
        const header = pageLabel(title, url);
        const codeEditors = countCodeEditors(result(1).result);
        const codeHint = codeEditors
          ? `\n[code-editor=monaco] ${codeEditors} code editor(s) on this page: read them with readPage and change them only with fill on their textbox ref.`
          : '';
        // An empty snapshot is an answer, not a failure — see the desktop executor.
        return {
          content: snapshot
            ? `${header}\n${snapshot}${codeHint}`
            : `${header}\nNo interactive elements (links, buttons, form fields, headings) are visible on this page. Use readPage to read its text, or screenshot to see it.`,
          state: { snapshot, title, url },
          success: true,
        };
      }
      case 'click': {
        return {
          content: `Clicked${args.ref ? ` ${String(args.ref)}` : ''}. Now at ${url}${title ? ` — "${title}"` : ''}. Take a new snapshot if the page changed.`,
          state: { title, url },
          success: true,
        };
      }
      case 'fill': {
        return {
          content: `${commands[0][0] === 'select' ? 'Selected' : 'Filled'} ${String(args.ref)} with "${String(args.text)}"${args.submit ? ' and pressed Enter' : ''}.`,
          success: true,
        };
      }
      case 'press': {
        const combo = parseBrowserKey(args.key, platform);
        const editCommand = browserEditCommandOf(combo, platform);
        // `execCommand` answers false when the page refuses it, e.g. paste without clipboard access.
        const refused = editCommand && result(1).result === false;
        return {
          content: `Pressed ${combo.combo}${refused ? `, but the page did not run ${editCommand}` : ''}.`,
          success: true,
        };
      }
      case 'setViewport': {
        const [, , width, height] = commands[0];
        return { content: `Viewport set to ${width}×${height}.`, success: true };
      }
      case 'scroll': {
        return { content: `Scrolled by ${String(args.dy)}px.`, success: true };
      }
      case 'screenshot': {
        const bytes = await options.readFile(options.screenshotPath);
        const { height, width } = pngSize(bytes);
        return {
          content: `Screenshot captured (${width}×${height}).`,
          state: { dataUrl: `data:image/png;base64,${toBase64(bytes)}`, height, width },
          success: true,
        };
      }
      default: {
        const pageText = (str(result(0).content) ?? '').slice(0, READ_PAGE_MAX_CHARS);
        const content = `${pageText}${formatCodeEditors(result(1).result)}`;
        return {
          content: `${pageLabel(title, url)}\n${content}`,
          state: { content, title, url },
          success: true,
        };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: '', error: message, success: false };
  }
};
