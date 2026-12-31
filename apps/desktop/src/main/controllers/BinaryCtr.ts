import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { promisify } from 'node:util';

import type {
  ClaudeAuthStatus,
  DetectHeterogeneousAgentCommandParams,
} from '@lobechat/electron-client-ipc';
import {
  getHeterogeneousAgentConfigOrThrow,
  isExternalAgentType,
  isLocalRuntimeHeterogeneousType,
} from '@lobechat/heterogeneous-agents';
import { resolveExternalAgentCommand } from '@lobechat/heterogeneous-agents/scanHost';
import { detectDshCommand, DSH_COMMAND } from '@lobechat/heterogeneous-agents/spawn';

import type { BinaryCategory, BinaryStatus } from '@/core/infrastructure/BinaryManager';
import { detectHeterogeneousCliCommand, invalidateLoginShellPathCache } from '@/modules/binaries';
import { createLogger } from '@/utils/logger';

import { ControllerModule, IpcMethod } from './index';

const execFilePromise = promisify(execFile);

const logger = createLogger('controllers:BinaryCtr');

/**
 * Binary Controller
 *
 * Provides IPC interface for querying binary detection status.
 * Frontend can use these methods to display binary availability to users.
 */
export default class BinaryCtr extends ControllerModule {
  static override readonly groupName = 'binary';

  private get manager() {
    return this.app.binaryManager;
  }

  /**
   * Detect a single binary
   */
  @IpcMethod()
  async detect(name: string, force = false): Promise<BinaryStatus> {
    logger.debug(`Detecting binary: ${name}, force: ${force}`);
    return this.manager.detect(name, force);
  }

  /** Recent scans whose environment refresh already ran; see `beginScan`. */
  private refreshedScanIds = new Set<string>();

  /**
   * Refresh the environment once per scan rather than once per agent.
   *
   * A list probes a dozen agents at once. Each used to drop the cached PATH and
   * everything learned inside WSL, so every list that opened re-probed WSL —
   * booting its VM and running the distro's shell start-up files — before it
   * could show anything. A Rescan still starts from nothing; a list that merely
   * opened re-reads PATH (an install since the last look should show) but
   * keeps what WSL already told this process.
   */
  private beginScan({ id, rescan }: NonNullable<DetectHeterogeneousAgentCommandParams['scan']>) {
    if (this.refreshedScanIds.has(id)) return;
    this.refreshedScanIds.add(id);
    // The picker and recommendations can overlap; bound the remembered ids.
    if (this.refreshedScanIds.size > 64) {
      const oldest = this.refreshedScanIds.values().next().value;
      if (oldest !== undefined) this.refreshedScanIds.delete(oldest);
    }
    invalidateLoginShellPathCache({ keepWslCache: platform() === 'win32' && !rescan });
  }

  @IpcMethod()
  async detectHeterogeneousAgentCommand(
    params: DetectHeterogeneousAgentCommandParams,
  ): Promise<BinaryStatus> {
    logger.debug('Detecting heterogeneous agent command:', params);
    const { scan } = params;
    if (scan) this.beginScan(scan);
    // Without a scan this is a one-off check, which refreshes as it always did.
    const refreshEnvironment = !scan;
    // Only a Rescan the user asked for (or a one-off check) may boot a stopped distro.
    const wslScope = platform() === 'win32' && scan && !scan.rescan ? 'running' : undefined;

    if (isLocalRuntimeHeterogeneousType(params.agentType)) {
      // DeepSeek Harness is the user-installed `dsh` CLI. Probe it the way the
      // launch path does, so the wizard never offers an agent that cannot run;
      // drop the cached login-shell PATH so a Rescan sees a fresh install.
      if (refreshEnvironment) invalidateLoginShellPathCache();
      return detectDshCommand(params.command?.trim() || DSH_COMMAND, undefined, { wslScope });
    }
    if (isExternalAgentType(params.agentType)) {
      if (refreshEnvironment) invalidateLoginShellPathCache();
      return resolveExternalAgentCommand(params.agentType, { wslScope });
    }

    const defaultCommand = getHeterogeneousAgentConfigOrThrow(params.agentType).defaultCommand;
    if (params.command === defaultCommand) {
      // Keep the explicit Rescan result in the same manager entry that launch
      // preflight reads. This refreshes both the login-shell PATH and stale
      // negative/positive binary status in one operation.
      return this.manager.detect(defaultCommand, true, { refreshEnvironment, wslScope });
    }

    // This is the Connect Agent Rescan path, and it bypasses `BinaryManager`
    // for custom commands, which have no registered manager entry. A user
    // pressing Rescan after installing one still has to see the PATH that its
    // installer wrote, not the one cached at first scan.
    if (refreshEnvironment) invalidateLoginShellPathCache();

    return detectHeterogeneousCliCommand(params.agentType, params.command, undefined, {
      wslScope,
    });
  }

  /**
   * Detect all registered binaries
   */
  @IpcMethod()
  async detectAll(force = false): Promise<Record<string, BinaryStatus>> {
    logger.debug(`Detecting all binaries, force: ${force}`);
    const results = await this.manager.detectAll(force);
    return Object.fromEntries(results);
  }

  /**
   * Detect all binaries in a category
   */
  @IpcMethod()
  async detectCategory(
    category: BinaryCategory,
    force = false,
  ): Promise<Record<string, BinaryStatus>> {
    logger.debug(`Detecting category: ${category}, force: ${force}`);
    const results = await this.manager.detectCategory(category, force);
    return Object.fromEntries(results);
  }

  /**
   * Get the best available binary in a category
   */
  @IpcMethod()
  async getBestTool(category: BinaryCategory): Promise<string | null> {
    logger.debug(`Getting best binary for category: ${category}`);
    return this.manager.getBestTool(category);
  }

  /**
   * Get cached status for a binary (no detection)
   */
  @IpcMethod()
  getStatus(name: string): BinaryStatus | null {
    return this.manager.getStatus(name) || null;
  }

  /**
   * Get all cached statuses (no detection)
   */
  @IpcMethod()
  getAllStatus(): Record<string, BinaryStatus> {
    return Object.fromEntries(this.manager.getAllStatus());
  }

  /**
   * Clear binary status cache
   */
  @IpcMethod()
  clearCache(name?: string): void {
    this.manager.clearCache(name);
    logger.debug(`Cleared binary cache${name ? ` for: ${name}` : ''}`);
  }

  /**
   * Get list of registered binary names
   */
  @IpcMethod()
  getRegistered(): string[] {
    return this.manager.getRegistered();
  }

  /**
   * Get all categories
   */
  @IpcMethod()
  getCategories(): BinaryCategory[] {
    return this.manager.getCategories();
  }

  /**
   * Get binaries in a category with their info
   */
  @IpcMethod()
  getInCategory(category: BinaryCategory): Array<{
    description?: string;
    name: string;
    priority?: number;
  }> {
    return this.manager.getInCategory(category).map((spec) => ({
      description: spec.description,
      name: spec.name,
      priority: spec.priority,
    }));
  }

  /**
   * Get Claude Code CLI auth/account status by running `claude auth status --json`.
   * Returns null if the CLI is unavailable or the command fails.
   */
  @IpcMethod()
  async getClaudeAuthStatus(command = 'claude'): Promise<ClaudeAuthStatus | null> {
    const resolvedCommand = command.trim() || 'claude';

    try {
      const { stdout } = await execFilePromise(resolvedCommand, ['auth', 'status', '--json'], {
        timeout: 5000,
        windowsHide: true,
      });
      return JSON.parse(stdout.trim()) as ClaudeAuthStatus;
    } catch (error) {
      logger.debug('Failed to get claude auth status:', error);
      return null;
    }
  }
}
