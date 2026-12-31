import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  getHeterogeneousAgentConfigOrThrow,
  HETEROGENEOUS_AGENT_CONFIGS,
  isExternalAgentType,
  isLocalHeterogeneousType,
  isLocalRuntimeHeterogeneousType,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from '@lobechat/heterogeneous-agents';
import { listHeterogeneousAgentModels } from '@lobechat/heterogeneous-agents/models';
import type {
  CliCommandStatus,
  HeterogeneousDetectOptions,
} from '@lobechat/heterogeneous-agents/resolveCliCommand';
import {
  detectHeterogeneousCliCommand,
  invalidateLoginShellPathCache,
} from '@lobechat/heterogeneous-agents/resolveCliCommand';
import {
  resolveExternalAgentCommand,
  scanHeterogeneousAgentsOnHost,
} from '@lobechat/heterogeneous-agents/scanHost';
import { detectDshCommand, DSH_COMMAND } from '@lobechat/heterogeneous-agents/spawn';
import type {
  HeterogeneousAgentModelCatalog,
  HeterogeneousCatalogAgentType,
  ListHeterogeneousAgentModelsParams,
} from '@lobechat/types';
import type { Command } from 'commander';

export interface DetectAgentCommandOptions {
  agentType: string;
  command?: string;
  passiveWsl?: boolean;
}

export interface ScanAgentsOptions {
  /**
   * When true, returns detailed `CliCommandStatus` per type (including `path`,
   * `resolvedPathEnv`, `error`, `version`) instead of the compact scan map.
   */
  details?: boolean;
  passiveWsl?: boolean;
  types?: string[];
}

export interface ListAgentModelsOptions {
  agentType: string;
  args?: string[];
  command?: string;
  cwd?: string;
}

const collectModelArg = (value: string, previous: string[] = []): string[] => [...previous, value];

const ALL_KNOWN_AGENT_TYPES = [
  ...HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
  ...EXTERNAL_AGENT_CONFIGS.map(({ type }) => type),
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
];

const detectOptions = (passiveWsl?: boolean): HeterogeneousDetectOptions =>
  passiveWsl ? { wslScope: 'running' } : {};

/**
 * Probe one heterogeneous agent binary using the exact resolution rules
 * `lh hetero exec` uses at runtime. Runs locally without login or gateway I/O.
 */
export const detectAgentCommand = async ({
  agentType,
  command,
  passiveWsl,
}: DetectAgentCommandOptions): Promise<CliCommandStatus> => {
  const trimmedType = agentType.trim();
  const options = detectOptions(passiveWsl);

  if (trimmedType === CUSTOM_EXTERNAL_AGENT_TYPE) {
    throw new Error('An external agent has no command of its own to detect');
  }

  if (isLocalRuntimeHeterogeneousType(trimmedType)) {
    return detectDshCommand(command?.trim() || DSH_COMMAND, undefined, options);
  }

  if (isExternalAgentType(trimmedType)) {
    return resolveExternalAgentCommand(trimmedType, options);
  }

  if (isLocalHeterogeneousType(trimmedType)) {
    const resolvedCommand =
      command?.trim() || getHeterogeneousAgentConfigOrThrow(trimmedType).defaultCommand;
    return detectHeterogeneousCliCommand(trimmedType, resolvedCommand, undefined, options);
  }

  throw new Error(`Unknown heterogeneous agent type: "${trimmedType}"`);
};

export interface ScanAgentsResult {
  agents: Record<
    string,
    CliCommandStatus | { available: boolean; reason?: string; version?: string }
  >;
}

/**
 * Probe multiple (or all) heterogeneous agents in one CLI process so all probes
 * share a single login-shell PATH and WSL lookup cache.
 */
export const scanAgents = async ({
  details,
  passiveWsl,
  types,
}: ScanAgentsOptions = {}): Promise<ScanAgentsResult> => {
  if (!details && !types?.length && !passiveWsl) {
    return { agents: await scanHeterogeneousAgentsOnHost() };
  }

  invalidateLoginShellPathCache();

  const targetTypes = types?.length ? types : ALL_KNOWN_AGENT_TYPES;
  const entries = await Promise.all(
    targetTypes.map(async (agentType) => {
      try {
        const status = await detectAgentCommand({ agentType, passiveWsl });
        if (details) return [agentType, status] as const;
        return [
          agentType,
          {
            available: status.available,
            ...(!status.available && status.error && { reason: status.error }),
            version: status.version,
          },
        ] as const;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return [
          agentType,
          details
            ? ({ available: false, error: message } satisfies CliCommandStatus)
            : { available: false, reason: message },
        ] as const;
      }
    }),
  );

  return { agents: Object.fromEntries(entries) };
};

/**
 * Query a heterogeneous CLI's model catalog using the exact same resolver and
 * environment rules as `lh hetero exec`.
 */
export const listAgentModels = async ({
  agentType,
  args,
  command,
  cwd,
}: ListAgentModelsOptions): Promise<HeterogeneousAgentModelCatalog> => {
  const params: ListHeterogeneousAgentModelsParams = {
    ...(args?.length ? { args } : {}),
    ...(command?.trim() ? { command: command.trim() } : {}),
    cwd: cwd || process.cwd(),
    env: process.env as Record<string, string>,
    type: agentType.trim() as HeterogeneousCatalogAgentType,
  };

  return listHeterogeneousAgentModels(params);
};

const parseTypesList = (raw?: string): string[] | undefined => {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
};

const formatDetectText = (agentType: string, status: CliCommandStatus): string => {
  if (!status.available) {
    return status.error
      ? `${agentType}: unavailable (${status.error})`
      : `${agentType}: unavailable`;
  }
  const version = status.version ? ` v${status.version}` : '';
  const binaryPath = status.path ? ` (${status.path})` : '';
  return `${agentType}: available${version}${binaryPath}`;
};

export function registerHeteroInspectSubcommands(hetero: Command) {
  hetero
    .command('detect')
    .description(
      'Detect whether a heterogeneous agent CLI is installed and runnable using this CLI runtime',
    )
    .requiredOption(
      '-t, --type <type>',
      'Agent type (e.g. codex, claude-code, antigravity, openclaw)',
    )
    .option('-c, --command <bin>', 'Override the binary name or path to probe')
    .option('--passive-wsl', 'Only probe already-running WSL distros on Windows')
    .option('--json', 'Output JSON')
    .action(
      async (options: { command?: string; json?: boolean; passiveWsl?: boolean; type: string }) => {
        const status = await detectAgentCommand({
          agentType: options.type,
          command: options.command,
          passiveWsl: options.passiveWsl,
        });
        if (options.json) {
          console.log(JSON.stringify(status));
        } else {
          console.log(formatDetectText(options.type, status));
        }
      },
    );

  hetero
    .command('scan')
    .description('Probe installed heterogeneous agent CLIs on this machine in one pass')
    .option('--types <types>', 'Comma-separated list of agent types to probe')
    .option('--details', 'Include resolved binary path, PATH override, and probe errors')
    .option('--passive-wsl', 'Only probe already-running WSL distros on Windows')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        details?: boolean;
        json?: boolean;
        passiveWsl?: boolean;
        types?: string;
      }) => {
        const result = await scanAgents({
          details: options.details,
          passiveWsl: options.passiveWsl,
          types: parseTypesList(options.types),
        });
        if (options.json) {
          console.log(JSON.stringify(result));
        } else {
          for (const [type, status] of Object.entries(result.agents)) {
            const available = status.available ? 'available' : 'unavailable';
            const version = status.version ? ` v${status.version}` : '';
            console.log(`${type}: ${available}${version}`);
          }
        }
      },
    );

  hetero
    .command('models')
    .description('List models supported by a locally installed heterogeneous agent CLI')
    .requiredOption('-t, --type <type>', 'Agent type (e.g. codex, claude-code, cursor)')
    .option('-c, --command <bin>', 'Override the binary name or path')
    .option('-d, --cwd <path>', 'Working directory for model discovery')
    .option(
      '--agent-arg <arg>',
      'Forward one extra argument to the underlying agent CLI (repeatable)',
      collectModelArg,
    )
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        agentArg?: string[];
        command?: string;
        cwd?: string;
        json?: boolean;
        type: string;
      }) => {
        const catalog = await listAgentModels({
          agentType: options.type,
          args: options.agentArg,
          command: options.command,
          cwd: options.cwd,
        });
        if (options.json) {
          console.log(JSON.stringify(catalog));
        } else if (catalog.status === 'error') {
          console.log(`${options.type}: error (${catalog.error.message})`);
        } else if (catalog.models.length === 0) {
          console.log(`${options.type}: no models reported`);
        } else {
          for (const model of catalog.models) {
            console.log(model.id);
          }
        }
      },
    );
}

/**
 * Fast-path registration used by `apps/cli/src/index.ts` for
 * `lh hetero detect|scan|models` so desktop probes skip loading `hetero exec`
 * and the rest of the CLI command tree.
 */
export function registerHeteroInspectCommand(program: Command) {
  const hetero = program.command('hetero').description('Inspect and run heterogeneous agent CLIs');
  registerHeteroInspectSubcommands(hetero);
}
