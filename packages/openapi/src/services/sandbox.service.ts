import type { LobeChatDatabase } from '@/database/type';
import { sandboxStorageRouter } from '@/server/routers/lambda/sandboxStorage';
import { MarketService } from '@/server/services/market';
import {
  createSandboxService,
  normalizeSandboxCommandResult,
  resolveSandboxSessionConfig,
} from '@/server/services/sandbox';

import { BaseService } from '../common/base.service';
import { ApiException } from '../common/errors';
import { resolvePagination } from '../helpers/pagination';
import type {
  CreateSandboxRequest,
  RunSandboxCommandRequest,
  SandboxCommandResponse,
  SandboxFileContentQuery,
  SandboxFileContentResponse,
  SandboxFileListQuery,
  SandboxFileListResponse,
  SandboxListQuery,
  SandboxResponse,
  WriteSandboxFileRequest,
} from '../types/sandbox.type';
import type { DeviceAuditActor, DeviceAuditEntry } from './device-audit';
import { recordDeviceAudit, runAudited } from './device-audit';

type SandboxCaller = ReturnType<typeof sandboxStorageRouter.createCaller>;
type Instance = NonNullable<Awaited<ReturnType<SandboxCaller['getInstance']>>>;

const toIso = (value: Date | string) => new Date(value).toISOString();

/**
 * The topic REST commands run their sandbox session under. Not a topic of
 * ours — it is never looked up — but the execution plane keys a session (and
 * the instance lease) to one; one per instance keeps consecutive API calls on
 * the same warm sandbox.
 */
export const sandboxApiTopicId = (instanceId: string) => `openapi-sandbox:${instanceId}`;

const toSandbox = (instance: {
  buildError: string | null;
  createdAt: Date | string;
  drive: 'personal' | 'public' | null | undefined;
  environmentId: string;
  id: string;
  name: string;
  status: string;
  workingDirectory: string;
}): SandboxResponse => ({
  buildError: instance.buildError ?? null,
  createdAt: toIso(instance.createdAt),
  drive: instance.drive ?? null,
  environmentId: instance.environmentId,
  id: instance.id,
  name: instance.name,
  status: instance.status as SandboxResponse['status'],
  workingDirectory: instance.workingDirectory,
});

/**
 * Cloud sandboxes on the public REST API.
 *
 * Listing, creating and file reads/writes go through the `sandboxStorage`
 * tRPC procedures, called server-side, so the drive, visibility and
 * environment-directory rules are the app's own. Commands go through
 * `resolveSandboxSessionConfig` + `createSandboxService` — the sandbox service
 * agent runs use — without the `lh` command rewrite of the client tool
 * route, so a key never receives a minted user token.
 *
 * Every write is recorded with {@link recordDeviceAudit}.
 */
export class SandboxRestService extends BaseService {
  private readonly caller: SandboxCaller;

  constructor(
    db: LobeChatDatabase,
    userId: string | null,
    workspaceId: string | undefined,
    private readonly actor: Omit<DeviceAuditActor, 'userId' | 'workspaceId'> = {},
  ) {
    super(db, userId, workspaceId);
    this.caller = sandboxStorageRouter.createCaller({ userId: this.userId, workspaceId });
  }

  private audit(entry: Omit<DeviceAuditEntry, 'resourceType'>) {
    return recordDeviceAudit(
      this.db,
      { ...this.actor, userId: this.userId, workspaceId: this.workspaceId },
      { ...entry, resourceType: 'sandbox' },
    );
  }

  private audited<T>(
    entry: Omit<DeviceAuditEntry, 'resourceType'>,
    work: () => Promise<T>,
    outcome: (result: T) => Record<string, unknown>,
  ) {
    return runAudited((done) => this.audit(done), entry, work, outcome);
  }

  /** A sandbox the caller may reach, or a 404 — never a hint that someone else's exists. */
  private async requireInstance(id: string): Promise<Instance> {
    const instance = await this.caller.getInstance({ id });
    if (!instance) throw this.createNotFoundError('Sandbox not found');
    return instance;
  }

  /** A path inside the sandbox, as the drive addresses it. */
  private drivePath(instance: Instance, path: string) {
    return path ? `${instance.workingDirectory}/${path}` : instance.workingDirectory;
  }

  private relativePath(instance: Instance, path: string) {
    const prefix = `${instance.workingDirectory}/`;
    if (path === instance.workingDirectory) return '';
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  }

  // ==================== Sandboxes ====================

  async listSandboxes(query: SandboxListQuery) {
    const { instances } = await this.caller.listInstances({
      environmentId: query.environmentId,
      withSizes: false,
    });
    const all = instances.map(toSandbox);
    const { limit, offset } = resolvePagination(query);

    return { items: all.slice(offset, offset + limit), total: all.length };
  }

  async getSandbox(id: string): Promise<SandboxResponse> {
    return toSandbox(await this.settleBuild(await this.requireInstance(id)));
  }

  /**
   * A build's verdict lands in the row only when someone asks the storage how
   * the build went — the Instances tab does, and a caller told by `POST
   * /sandboxes` to poll this endpoint is the other. So settle a build that
   * still has an id here before answering: without it a client following the
   * documented flow keeps reading `pending` after the build has finished,
   * because nothing else in this surface writes the verdict.
   *
   * A storage that cannot answer leaves the row as it was — the next poll is
   * where that belongs, not this reply.
   */
  private async settleBuild(instance: Instance): Promise<Instance> {
    if (!instance.buildId) return instance;

    await this.caller
      .instanceBuildStatus({ id: instance.id, topicId: sandboxApiTopicId(instance.id) })
      .catch(() => undefined);

    return this.requireInstance(instance.id);
  }

  async createSandbox(request: CreateSandboxRequest): Promise<SandboxResponse> {
    const metadata = {
      environmentId: request.environmentId,
      workingDirectory: request.workingDirectory ?? null,
    };

    let created;
    try {
      created = request.workingDirectory
        ? await this.caller.createInstance({
            environmentId: request.environmentId,
            name: request.name ?? request.workingDirectory,
            workingDirectory: request.workingDirectory,
          })
        : await this.caller
            .createInstanceForEnvironment({ environmentId: request.environmentId })
            // the derived path names the row after its directory; keep the name asked for
            .then(async (instance) => {
              if (!request.name || request.name === instance.name) return instance;
              await this.caller.renameInstance({ id: instance.id, name: request.name });
              return { ...instance, name: request.name };
            });
    } catch (error) {
      // no sandbox exists yet, so the refused attempt is filed under its environment
      await this.audit({
        action: 'sandbox.created',
        metadata: {
          ...metadata,
          error: error instanceof Error ? error.message : String(error),
          success: false,
        },
        resourceId: request.environmentId,
      });
      throw error;
    }

    // What the app's dialog fires next: start the build of an instance that
    // has something to clone or install. Returns once the build has started; a
    // failure to start leaves the sandbox `pending`, and the reason is recorded.
    let buildStartError: string | null = null;
    if (created.status === 'pending') {
      await this.caller.startInstanceBuild({ id: created.id }).catch((error: unknown) => {
        buildStartError = error instanceof Error ? error.message : String(error);
      });
    }

    await this.audit({
      action: 'sandbox.created',
      metadata: {
        ...metadata,
        buildStartError,
        success: true,
        workingDirectory: created.workingDirectory,
      },
      resourceId: created.id,
    });

    return this.getSandbox(created.id);
  }

  // ==================== Files ====================

  async listFiles(id: string, query: SandboxFileListQuery): Promise<SandboxFileListResponse> {
    const instance = await this.requireInstance(id);
    const listing = await this.caller.listFiles({
      drive: instance.drive ?? undefined,
      instanceId: id,
      path: this.drivePath(instance, query.path),
      recursive: query.recursive,
    });

    return {
      entries: listing.entries.map((entry) => ({
        isDirectory: entry.isDirectory,
        modifiedAt: entry.modifiedAt ?? null,
        name: entry.name,
        path: this.relativePath(instance, entry.path),
        size: entry.size ?? null,
      })),
      truncated: listing.truncated,
    };
  }

  async readFile(id: string, query: SandboxFileContentQuery): Promise<SandboxFileContentResponse> {
    const instance = await this.requireInstance(id);
    const file = await this.caller.readFile({
      drive: instance.drive ?? undefined,
      instanceId: id,
      path: this.drivePath(instance, query.path),
    });

    return { content: file.content, mimeType: file.mimeType ?? null, path: query.path };
  }

  async writeFile(id: string, request: WriteSandboxFileRequest) {
    const instance = await this.requireInstance(id);
    // the files live on the sandbox's drive: `getInstance` answers `null` when
    // the row is on a drive this caller cannot see (a private environment that
    // was later published). This write names a path, not the instance, so a
    // defaulted drive would create or overwrite the same relative path on the
    // workspace's public drive and report success for the wrong sandbox.
    // Hoisted into a local so the narrowing survives into the audited closure.
    const { drive } = instance;
    if (!drive) {
      throw new ApiException(403, 'forbidden', 'This sandbox is on a drive you cannot access');
    }

    await this.audited(
      {
        action: 'sandbox.file_written',
        metadata: { bytes: Buffer.byteLength(request.content), path: request.path },
        resourceId: id,
      },
      // by its path on the drive, not `instanceId`: the sandbox directory is an
      // ordinary folder to write in, and naming the instance is the legacy
      // route into its build state, which the procedure refuses
      () =>
        this.caller.writeFile({
          content: request.content,
          drive,
          path: this.drivePath(instance, request.path),
        }),
      () => ({ success: true }),
    );

    return { path: request.path, written: true as const };
  }

  // ==================== Commands ====================

  async runCommand(id: string, request: RunSandboxCommandRequest): Promise<SandboxCommandResponse> {
    const instance = await this.requireInstance(id);

    const session = await resolveSandboxSessionConfig({
      instanceId: id,
      isShareVisitorRun: false,
      serverDB: this.db,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    if (!session.claim) {
      throw new ApiException(403, 'forbidden', 'This account has no persistent sandbox workspace');
    }
    // A legacy instance runs as a plain folder on its drive (T-14825): the
    // session must land in this instance's directory, not a fallback.
    if (session.mode !== 'drive' || session.cwd !== instance.workingDirectory) {
      throw new ApiException(
        409,
        'conflict',
        `Sandbox ${id} cannot run commands right now (${session.fallback ?? 'unavailable'})`,
      );
    }

    const sandbox = createSandboxService({
      marketService: new MarketService({
        userInfo: {
          sandboxStorage: session.claim,
          userId: this.userId,
          workspaceId: this.workspaceId,
        },
      }),
      sandboxCwd: session.cwd,
      sandboxInitialization: session.initialization,
      sandboxInstanceId: session.environment,
      sandboxMode: session.mode,
      sandboxSpecification: session.specification,
      sandboxWorkingDir: session.workingDir,
      serverDB: this.db,
      topicId: sandboxApiTopicId(id),
      userId: this.userId,
    });

    const entry = {
      action: 'sandbox.command_executed' as const,
      metadata: { command: request.command, workingDirectory: instance.workingDirectory },
      resourceId: id,
    };
    // the dispatch is on record before the sandbox runs it; the outcome follows
    await this.audit({ ...entry, metadata: { ...entry.metadata, phase: 'dispatched' } });

    return this.audited(
      { ...entry, metadata: { ...entry.metadata, phase: 'completed' } },
      async () => {
        const normalized = normalizeSandboxCommandResult(
          await sandbox.callTool('runCommand', {
            command: request.command,
            description: 'Run a command from the LobeHub API',
            timeout: request.timeoutMs,
          }),
        );
        return {
          exitCode: normalized.exitCode ?? null,
          output: normalized.output,
          stderr: normalized.stderr ?? null,
          success: normalized.success,
        };
      },
      (result) => ({ exitCode: result.exitCode, success: result.success }),
    );
  }
}
