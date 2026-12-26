import { z } from 'zod';

import type { TopicGroupMode } from '../topic/topic';

export interface HeterogeneousAgentAuthDescriptor {
  docsUrl: string;
  errorMessage: string;
  /** Case-insensitive RegExp sources used to recognize authentication failures. */
  patterns: readonly string[];
  signInCommand: string;
}

export interface HeterogeneousAgentInstallDescriptor {
  commands: readonly string[];
  docsUrl: string;
  /**
   * What a device runs to install the CLI when someone asks for it remotely.
   * Omit until the vendor's installer has been seen to finish without a
   * terminal and without root; the device then only shows `commands`.
   */
  remote?: {
    /** One of `commands`. Runs in `bash`. */
    command: string;
    /** Node `os.platform()` values the command works on. */
    platforms: readonly string[];
  };
}

/**
 * How an installed CLI moves to its newest release. Agents without one show
 * their version but never offer an update.
 */
export interface HeterogeneousAgentUpdateDescriptor {
  /** Terminal commands that update an existing install, one per install method. */
  commands: readonly string[];
  /** npm package whose `latest` dist-tag names the newest release. */
  npmPackage: string;
  /**
   * Arguments that make the CLI update itself (`claude update`), so a device
   * can update it remotely. Omit when the CLI has no self-updater; the device
   * card then only shows `commands`.
   */
  selfUpdateArgs?: readonly string[];
}

/**
 * Static, serializable source of truth for a local heterogeneous CLI agent.
 * Runtime adapters and drivers remain provider-specific; identity and host
 * metadata must be added here exactly once.
 */
export interface LocalHeterogeneousAgentDescriptor {
  auth: HeterogeneousAgentAuthDescriptor;
  defaultCommand: string;
  /**
   * Topic-list grouping the agent's conversations fall back to when neither the
   * agent nor the user has pinned an explicit mode. CLI agents run anchored to a
   * working directory, so folder-based `byProject` grouping is the natural
   * default for them. Omit to inherit the global user preference.
   */
  defaultTopicGroupMode?: TopicGroupMode;
  iconId: string;
  install: HeterogeneousAgentInstallDescriptor;
  kind: 'local-cli';
  menuKey: string;
  menuLabelKey: string;
  resume: { supported: boolean };
  title: string;
  type: string;
  update?: HeterogeneousAgentUpdateDescriptor;
}

const COMMON_AUTH_REQUIRED_PATTERNS = [
  'failed to authenticate',
  'invalid authentication credentials',
  'authentication[_ ]error',
  'not authenticated',
  '\\bunauthorized\\b',
  '\\b401\\b',
  'no api key found',
  'no models available',
] as const;

export const HETEROGENEOUS_AGENT_CONFIGS = [
  {
    auth: {
      docsUrl: 'https://antigravity.google/docs/cli/install/',
      errorMessage: 'Antigravity could not authenticate. Run `agy` and sign in, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'not logged in',
        'please (?:log|sign) in',
      ],
      signInCommand: 'agy',
    },
    defaultCommand: 'agy',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Antigravity',
    install: {
      commands: ['curl -fsSL https://antigravity.google/cli/install.sh | bash'],
      docsUrl: 'https://antigravity.google/docs/cli/install/',
      remote: {
        command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
        platforms: ['darwin', 'linux'],
      },
    },
    kind: 'local-cli',
    menuKey: 'newAntigravityAgent',
    menuLabelKey: 'newAntigravityAgent',
    resume: { supported: true },
    title: 'Antigravity',
    type: 'antigravity',
  },
  {
    auth: {
      docsUrl: 'https://ampcode.com/manual',
      errorMessage:
        'Amp could not authenticate. Run `amp login` or configure AMP_API_KEY, then retry.',
      patterns: [...COMMON_AUTH_REQUIRED_PATTERNS, 'please (?:log|sign) in', 'amp_api_key'],
      signInCommand: 'amp login',
    },
    defaultCommand: 'amp',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Amp',
    install: {
      commands: [
        'curl -fsSL https://ampcode.com/install.sh | bash',
        'brew install ampcode/tap/ampcode',
      ],
      docsUrl: 'https://ampcode.com/manual',
    },
    kind: 'local-cli',
    menuKey: 'newAmpAgent',
    menuLabelKey: 'newAmpAgent',
    resume: { supported: true },
    title: 'Amp',
    type: 'amp',
  },
  {
    auth: {
      docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup',
      errorMessage:
        'Claude Code could not authenticate. Sign in again or refresh its credentials, then retry.',
      // Current Claude Code builds can emit this as plain process output before
      // the structured result event reaches the adapter. Keep it in the shared
      // process classifier so server-side `heteroFinish` can still recover the
      // dedicated auth-required error card from a flattened payload.
      patterns: [...COMMON_AUTH_REQUIRED_PATTERNS, 'not logged in'],
      signInCommand: 'claude',
    },
    defaultCommand: 'claude',
    defaultTopicGroupMode: 'byProject',
    iconId: 'ClaudeCode',
    install: {
      commands: [
        'curl -fsSL https://claude.ai/install.sh | bash',
        'brew install --cask claude-code',
      ],
      docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup',
      remote: {
        command: 'curl -fsSL https://claude.ai/install.sh | bash',
        platforms: ['darwin', 'linux'],
      },
    },
    kind: 'local-cli',
    menuKey: 'newClaudeCodeAgent',
    menuLabelKey: 'newClaudeCodeAgent',
    resume: { supported: true },
    title: 'Claude Code',
    type: 'claude-code',
    update: {
      commands: ['claude update', 'brew upgrade --cask claude-code'],
      npmPackage: '@anthropic-ai/claude-code',
      selfUpdateArgs: ['update'],
    },
  },
  {
    auth: {
      docsUrl: 'https://www.codebuddy.ai/docs/cli/installation',
      errorMessage: 'CodeBuddy could not authenticate. Run `codebuddy`, use `/login`, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'please use \\/login',
        'not logged in',
      ],
      signInCommand: 'codebuddy',
    },
    defaultCommand: 'codebuddy',
    defaultTopicGroupMode: 'byProject',
    iconId: 'CodeBuddy',
    install: {
      commands: [
        'npm install -g @tencent-ai/codebuddy-code',
        'brew install Tencent-CodeBuddy/tap/codebuddy-code',
      ],
      docsUrl: 'https://www.codebuddy.ai/docs/cli/installation',
    },
    kind: 'local-cli',
    menuKey: 'newCodeBuddyAgent',
    menuLabelKey: 'newCodeBuddyAgent',
    resume: { supported: true },
    title: 'CodeBuddy',
    type: 'codebuddy',
  },
  {
    auth: {
      docsUrl: 'https://github.com/openai/codex#installing-and-running-codex-cli',
      errorMessage:
        'Codex could not authenticate. Sign in again or refresh its credentials, then retry.',
      patterns: COMMON_AUTH_REQUIRED_PATTERNS,
      signInCommand: 'codex',
    },
    defaultCommand: 'codex',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Codex',
    install: {
      commands: ['npm install -g @openai/codex', 'brew install --cask codex'],
      docsUrl: 'https://github.com/openai/codex#installing-and-running-codex-cli',
    },
    kind: 'local-cli',
    menuKey: 'newCodexAgent',
    menuLabelKey: 'newCodexAgent',
    resume: { supported: true },
    title: 'Codex',
    type: 'codex',
  },
  {
    auth: {
      docsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
      errorMessage:
        'GitHub Copilot CLI could not authenticate. Run `copilot login` in your terminal, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'not authenticated',
        'not logged in',
        'copilot login',
        'gh auth login',
      ],
      signInCommand: 'copilot login',
    },
    defaultCommand: 'copilot',
    defaultTopicGroupMode: 'byProject',
    iconId: 'GithubCopilot',
    install: {
      commands: [
        'curl -fsSL https://gh.io/copilot-install | bash',
        'npm install -g @github/copilot',
      ],
      docsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    },
    kind: 'local-cli',
    menuKey: 'newCopilotAgent',
    menuLabelKey: 'newCopilotAgent',
    resume: { supported: true },
    title: 'GitHub Copilot',
    type: 'copilot',
  },
  {
    auth: {
      docsUrl: 'https://cursor.com/docs/cli/installation',
      errorMessage: 'Cursor could not authenticate. Run `agent login`, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'not logged in',
        // Cursor ACP reports a sign-in it could not complete as invalid params, not as -32000.
        'failed to open browser for login',
        'ACP request failed \\(authenticate\\)',
        'ACP request timed out: authenticate',
      ],
      signInCommand: 'agent login',
    },
    defaultCommand: 'agent',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Cursor',
    install: {
      commands: ['curl https://cursor.com/install -fsS | bash'],
      docsUrl: 'https://cursor.com/docs/cli/installation',
    },
    kind: 'local-cli',
    menuKey: 'newCursorAgent',
    menuLabelKey: 'newCursorAgent',
    resume: { supported: true },
    title: 'Cursor',
    type: 'cursor',
  },
  {
    auth: {
      docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
      errorMessage:
        'Factory Droid could not authenticate. Run `droid` to sign in or configure FACTORY_API_KEY, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'factory_api_key',
        'device pairing',
      ],
      signInCommand: 'droid',
    },
    defaultCommand: 'droid',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Droid',
    install: {
      commands: [
        'curl -fsSL https://app.factory.ai/cli | sh',
        'irm https://app.factory.ai/cli/windows | iex',
      ],
      docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
    },
    kind: 'local-cli',
    menuKey: 'newDroidAgent',
    menuLabelKey: 'newDroidAgent',
    resume: { supported: true },
    title: 'Factory Droid',
    type: 'droid',
  },
  {
    auth: {
      docsUrl: 'https://docs.devin.ai/cli/enterprise/devin-auth',
      errorMessage: 'Devin could not authenticate. Run `devin auth login`, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'not logged in',
        'devin auth login',
      ],
      signInCommand: 'devin auth login',
    },
    defaultCommand: 'devin',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Devin',
    install: {
      commands: [
        'curl -fsSL https://cli.devin.ai/install.sh | bash',
        'irm https://static.devin.ai/cli/setup.ps1 | iex',
      ],
      docsUrl: 'https://docs.devin.ai/cli',
    },
    kind: 'local-cli',
    menuKey: 'newDevinAgent',
    menuLabelKey: 'newDevinAgent',
    resume: { supported: true },
    title: 'Devin',
    type: 'devin',
  },
  {
    auth: {
      docsUrl: 'https://docs.x.ai/build/overview',
      errorMessage: 'Grok Build could not authenticate. Run `grok login`, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'no cached auth token found',
        'session expired',
        'run `grok login`',
      ],
      signInCommand: 'grok login',
    },
    defaultCommand: 'grok',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Grok',
    install: {
      commands: [
        'curl -fsSL https://x.ai/cli/install.sh | bash',
        'irm https://x.ai/cli/install.ps1 | iex',
      ],
      docsUrl: 'https://docs.x.ai/build/overview',
    },
    kind: 'local-cli',
    menuKey: 'newGrokBuildAgent',
    menuLabelKey: 'newGrokBuildAgent',
    resume: { supported: true },
    title: 'Grok Build',
    type: 'grok-build',
  },
  {
    auth: {
      docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
      errorMessage: 'Kimi Code could not authenticate. Run `kimi`, use `/login`, then retry.',
      patterns: [...COMMON_AUTH_REQUIRED_PATTERNS, 'no model configured'],
      signInCommand: 'kimi',
    },
    defaultCommand: 'kimi',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Kimi',
    install: {
      commands: [
        'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
        'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
      ],
      docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
    },
    kind: 'local-cli',
    menuKey: 'newKimiCodeAgent',
    menuLabelKey: 'newKimiCodeAgent',
    resume: { supported: true },
    title: 'Kimi Code',
    type: 'kimi-code',
  },
  {
    auth: {
      docsUrl: 'https://opencode.ai/docs',
      errorMessage:
        'OpenCode could not authenticate. Sign in again or refresh its credentials, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication',
        'invalid.*(?:credential|token|key)',
      ],
      signInCommand: 'opencode auth login',
    },
    defaultCommand: 'opencode',
    defaultTopicGroupMode: 'byProject',
    iconId: 'OpenCode',
    install: {
      commands: ['curl -fsSL https://opencode.ai/install | bash'],
      docsUrl: 'https://opencode.ai/docs',
    },
    kind: 'local-cli',
    menuKey: 'newOpenCodeAgent',
    menuLabelKey: 'newOpenCodeAgent',
    resume: { supported: true },
    title: 'OpenCode',
    type: 'opencode',
  },
  {
    auth: {
      docsUrl: 'https://github.com/earendil-works/pi',
      errorMessage: 'Pi could not authenticate. Run `pi`, use `/login`, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'invalid (?:authentication )?(?:credentials?|tokens?|api keys?)',
      ],
      signInCommand: 'pi',
    },
    defaultCommand: 'pi',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Pi',
    install: {
      commands: ['npm install -g @earendil-works/pi-coding-agent'],
      docsUrl: 'https://github.com/earendil-works/pi',
    },
    kind: 'local-cli',
    menuKey: 'newPiAgent',
    menuLabelKey: 'newPiAgent',
    resume: { supported: true },
    title: 'Pi',
    type: 'pi',
  },
  {
    auth: {
      docsUrl: 'https://docs.qoder.com/cli/authentication',
      errorMessage:
        'Qoder could not authenticate. Run `qoder login` or `qodercli login`, then retry.',
      patterns: [...COMMON_AUTH_REQUIRED_PATTERNS, 'not logged in', 'please run \\/login'],
      signInCommand: 'qodercli login',
    },
    defaultCommand: 'qodercli',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Qoder',
    install: {
      commands: [
        'curl -fsSL https://qoder.com/install | bash',
        'npm install -g @qoder-ai/qodercli',
      ],
      docsUrl: 'https://docs.qoder.com/cli/installation',
    },
    kind: 'local-cli',
    menuKey: 'newQoderAgent',
    menuLabelKey: 'newQoderAgent',
    resume: { supported: true },
    title: 'Qoder',
    type: 'qoder',
  },
  {
    auth: {
      docsUrl: 'https://docs.volcengine.com/docs/86677/2387326?lang=zh',
      errorMessage: 'TRAE CLI could not authenticate. Sign in through TRAE Enterprise, then retry.',
      patterns: [
        ...COMMON_AUTH_REQUIRED_PATTERNS,
        'authentication required',
        'not logged in',
        'please (?:log|sign) in',
      ],
      signInCommand: 'traecli',
    },
    defaultCommand: 'traecli',
    defaultTopicGroupMode: 'byProject',
    iconId: 'Trae',
    install: {
      commands: [],
      docsUrl: 'https://docs.volcengine.com/docs/86677/2387326?lang=zh',
    },
    kind: 'local-cli',
    menuKey: 'newTraeAgent',
    menuLabelKey: 'newTraeAgent',
    resume: { supported: true },
    title: 'TRAE CLI',
    type: 'trae',
  },
] as const satisfies readonly LocalHeterogeneousAgentDescriptor[];

export const LOCAL_HETEROGENEOUS_AGENT_TYPES = HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type);

export const LocalHeterogeneousAgentTypeSchema = z.enum(LOCAL_HETEROGENEOUS_AGENT_TYPES);

export interface ExternalAgentCliDescriptor {
  command: string;
  validation: {
    helpKeywords?: readonly string[];
    keywords?: readonly string[];
    pattern?: string;
  };
  wellKnownHomePaths?: readonly string[];
}

/**
 * How a device runs one turn of an external agent and gets its answer back. Every external
 * agent — the built-in presets and the ones a person registers on their own machine — is run
 * from this one description, so adding an agent never needs a new code path.
 *
 * Placeholders in `args` / `resumeArgs`:
 * - `{prompt}`: the turn's prompt (with the notify protocol appended when `reply` is `notify`);
 * - `{sessionId}`: LobeHub's stable key for the conversation (the topic, or the operation for a
 *   group member), for agents that take a caller-chosen session id;
 * - `{agentId}`: the agent selected inside the external runtime (e.g. an OpenClaw agent name);
 * - `{resumeId}`: the session id the agent itself printed last turn (`session.capture`).
 *
 * When no argument carries `{prompt}`, the prompt is written to the process's stdin instead.
 */
export interface ExternalAgentInvocation {
  args: readonly string[];
  /** `{agentId}` when the agent row does not pick one. */
  defaultAgentId?: string;
  /**
   * - `notify`: the agent reports back itself through `lh notify` (it needs a shell);
   * - `stdout`: whatever the process prints is posted as the reply when it exits.
   */
  reply: 'notify' | 'stdout';
  /** Appended when a previous turn captured a session id; carries `{resumeId}`. */
  resumeArgs?: readonly string[];
  /**
   * How turns of one conversation are linked. Omitted: every turn starts fresh (unless
   * `{sessionId}` in `args` already links them). `capture`: a regex whose first group is the
   * agent's own session id, read from `from` after each turn and passed back via `resumeArgs`.
   */
  session?: { capture: string; from: 'stderr' | 'stdout' };
}

/** A built-in external agent: a known runtime LobeHub can find, validate and run. */
export interface ExternalAgentDescriptor {
  cli: ExternalAgentCliDescriptor;
  invocation: ExternalAgentInvocation;
  kind: 'external';
  title: string;
  type: string;
}

/**
 * The agent type of an external agent the person registered on their own device
 * (`lh agent connect --exec`). Its invocation lives only in that device's registry, and the agent
 * row names it by `externalAgentId` — the server never stores a command for a device to run.
 */
export const CUSTOM_EXTERNAL_AGENT_TYPE = 'external';

/**
 * One external agent registered on a device, as the device's registry file holds it. The file is
 * the only place its command lives.
 */
export const ExternalAgentRegistrationSchema = z.object({
  args: z.array(z.string()).default([]),
  avatar: z.string().optional(),
  command: z.string().min(1),
  description: z.string().optional(),
  reply: z.enum(['notify', 'stdout']).default('stdout'),
  resumeArgs: z.array(z.string()).optional(),
  session: z
    .object({ capture: z.string().min(1), from: z.enum(['stderr', 'stdout']).default('stderr') })
    .optional(),
  title: z.string().min(1),
});

export type ExternalAgentRegistration = z.infer<typeof ExternalAgentRegistrationSchema>;

/** A registered external agent as a device scan reports it — never its command. */
export interface ExternalAgentListing {
  available: boolean;
  avatar?: string;
  description?: string;
  id: string;
  reason?: string;
  title: string;
}

/** @deprecated Use `ExternalAgentCliDescriptor`. */
export type RemoteHeterogeneousAgentCliDescriptor = ExternalAgentCliDescriptor;
/** @deprecated Use `ExternalAgentDescriptor`. */
export type RemoteHeterogeneousAgentDescriptor = ExternalAgentDescriptor;

/**
 * A runtime LobeHub drives over a protocol instead of parsing a CLI's JSONL
 * dialect — the DeepSeek Harness CLI (`dsh`) serving its `acp` profile over
 * stdio. The `dsh` executable is user-installed; nothing ships with
 * LobeHub.
 */
export interface LocalRuntimeHeterogeneousAgentDescriptor {
  /** Executable the user installs; probed before the runtime is offered. */
  defaultCommand: string;
  defaultModel: string;
  defaultTopicGroupMode?: TopicGroupMode;
  iconId: string;
  kind: 'local-runtime';
  title: string;
  type: string;
}

export const LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS = [
  {
    defaultCommand: 'dsh',
    defaultModel: 'deepseek-v4-flash',
    defaultTopicGroupMode: 'byProject',
    iconId: 'DeepSeek',
    kind: 'local-runtime',
    title: 'DeepSeek Harness',
    type: 'deepseek-harness',
  },
] as const satisfies readonly LocalRuntimeHeterogeneousAgentDescriptor[];

/**
 * Every agent type that runs on the producer's machine and streams through
 * `heteroIngest` / `heteroFinish`: descriptor-backed CLIs plus protocol-driven runtimes.
 */
export const LocalExecutionHeterogeneousAgentTypeSchema = z.enum([
  ...LOCAL_HETEROGENEOUS_AGENT_TYPES,
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
]);

export const EXTERNAL_AGENT_CONFIGS = [
  {
    cli: {
      command: 'openclaw',
      validation: {
        helpKeywords: ['Usage: openclaw'],
        keywords: ['openclaw'],
        pattern: '^v?\\d+\\.\\d+\\.\\d+(?:[-+][\\dA-Za-z.-]+)?$',
      },
      wellKnownHomePaths: ['.openclaw/bin/openclaw', '.local/bin/openclaw'],
    },
    // `openclaw agent --local` handles one message and exits; `--session-id` links the turns
    // into one conversation on disk. OpenClaw reports back through `lh notify`.
    invocation: {
      args: [
        'agent',
        '--agent',
        '{agentId}',
        '--session-id',
        '{sessionId}',
        '--message',
        '{prompt}',
        '--local',
      ],
      defaultAgentId: 'main',
      reply: 'notify',
    },
    kind: 'external',
    title: 'OpenClaw',
    type: 'openclaw',
  },
  {
    cli: {
      command: 'hermes',
      validation: { keywords: ['hermes'] },
      wellKnownHomePaths: ['.local/bin/hermes'],
    },
    // In `--quiet` mode stdout is the answer alone, and the session id to resume next turn is
    // printed to stderr.
    invocation: {
      args: ['chat', '--query', '{prompt}', '--quiet', '--accept-hooks'],
      reply: 'stdout',
      resumeArgs: ['--resume', '{resumeId}'],
      session: { capture: '^session_id:\\s*(\\S+)\\s*$', from: 'stderr' },
    },
    kind: 'external',
    title: 'Hermes',
    type: 'hermes',
  },
] as const satisfies readonly ExternalAgentDescriptor[];

/** @deprecated Use `EXTERNAL_AGENT_CONFIGS`. */
export const REMOTE_HETEROGENEOUS_AGENT_CONFIGS = EXTERNAL_AGENT_CONFIGS;

/** Every external agent type: the built-in presets, then agents registered on a device. */
export const EXTERNAL_AGENT_TYPES = [
  ...EXTERNAL_AGENT_CONFIGS.map(({ type }) => type),
  CUSTOM_EXTERNAL_AGENT_TYPE,
] as const;

export const isExternalAgentType = (type: string | undefined): type is ExternalAgentType =>
  !!type && (EXTERNAL_AGENT_TYPES as readonly string[]).includes(type);

export const getExternalAgentPreset = (type: string) =>
  EXTERNAL_AGENT_CONFIGS.find((config) => config.type === type);

export type HeterogeneousAgentDescriptor =
  | (typeof HETEROGENEOUS_AGENT_CONFIGS)[number]
  | (typeof LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS)[number]
  | (typeof EXTERNAL_AGENT_CONFIGS)[number];

export type HeterogeneousAgentMenuLabelKey =
  (typeof HETEROGENEOUS_AGENT_CONFIGS)[number]['menuLabelKey'];
export type LocalHeterogeneousAgentType = (typeof HETEROGENEOUS_AGENT_CONFIGS)[number]['type'];
export type LocalRuntimeHeterogeneousAgentType =
  (typeof LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS)[number]['type'];
/** A built-in external agent preset (`openclaw`, `hermes`). */
export type ExternalAgentPresetType = (typeof EXTERNAL_AGENT_CONFIGS)[number]['type'];
/** Every external agent type: the presets plus agents registered on a device. */
export type ExternalAgentType = ExternalAgentPresetType | typeof CUSTOM_EXTERNAL_AGENT_TYPE;
/** @deprecated Use `ExternalAgentType`. */
export type RemoteHeterogeneousAgentType = ExternalAgentType;
export type HeterogeneousAgentType =
  LocalHeterogeneousAgentType | LocalRuntimeHeterogeneousAgentType | ExternalAgentType;
