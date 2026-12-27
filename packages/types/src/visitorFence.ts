/**
 * The visitor fence: how a cloud machine runs a share visitor's calls.
 *
 * A visitor of a shared Agent that runs on a managed cloud device never works
 * on the machine itself. Every call runs behind a fence the device puts up:
 * one directory of the visitor's own (read and write), the directories the
 * owner shares with visitors (read only), and the public internet.
 */

/**
 * Device capability (in `supportedAgentRuntimes`) of a client that can fence a
 * share visitor's calls. It is checked on the machine, not assumed from the
 * client's version: the same client on a kernel without the needed isolation
 * does not advertise it.
 */
export const VISITOR_FENCE_RUNTIME = 'visitor-fence-v1';

/**
 * The tool api and device RPC that carry a fenced call. They have names of
 * their own, instead of a flag on the plain call, so that a client that does
 * not know the fence answers "unknown" and can never run the call unfenced.
 */
export const VISITOR_FENCE_TOOL_API = 'runVisitorFencedTool';
export const VISITOR_FENCE_RPC_METHOD = 'runVisitorFencedRpc';

/** Who is behind the fence and what they may read. Built by the server, never from model input. */
export interface VisitorFence {
  /** The shared Agent: the same visitor has a separate directory with each Agent. */
  agentId: string;
  /** Absolute paths on the device the owner shares with visitors, read only. */
  sharedPaths: string[];
  /** The visitor's user id. */
  visitorUserId: string;
}

/**
 * A visitor's access to the managed cloud device their run goes to. The run may
 * use this device only, and every call on it runs behind the fence.
 */
export interface VisitorFenceGrant {
  deviceId: string;
  /** See {@link VisitorFence.sharedPaths}. */
  sharedPaths: string[];
}

/** `arguments` of a {@link VISITOR_FENCE_TOOL_API} call. */
export interface VisitorFencedToolArguments {
  apiName: string;
  /** The plain call's own `arguments` JSON. */
  arguments: string;
  fence: VisitorFence;
}

/** Device RPCs a visitor's run may make, each run behind the fence. */
export const VISITOR_FENCED_RPC_METHODS = [
  'prepareSkillDirectory',
  'readExternalAssetForPublish',
] as const;

export type VisitorFencedRpcMethod = (typeof VISITOR_FENCED_RPC_METHODS)[number];

/** `params` of a {@link VISITOR_FENCE_RPC_METHOD} call. */
export interface VisitorFencedRpcParams {
  fence: VisitorFence;
  method: VisitorFencedRpcMethod;
  params: unknown;
}

/** One visitor's directory with one Agent on a device. */
export interface VisitorDirectoryUsage {
  bytes: number;
  /** ISO 8601 time of the directory's last use. */
  updatedAt: string;
  visitorUserId: string;
}

export interface VisitorDirectoriesParams {
  agentId: string;
  /** Shared directories to check; see {@link VisitorDirectoriesResult.refusedPaths}. */
  sharedPaths?: string[];
}

export interface VisitorDirectoriesResult {
  directories: VisitorDirectoryUsage[];
  /** The most one visitor may store. */
  limitBytes: number;
  /**
   * Of the asked shared paths, those the device never opens to visitors, such as the home
   * directory. A fence that names one does not start.
   */
  refusedPaths: string[];
  /** Whether this machine can hold the fence; without it every visitor call is refused. */
  supported: boolean;
}

/**
 * Where the visitor directories live on a device: `<home>/share-visitors/<agentId>/<visitorUserId>`.
 * A plain folder in the owner's home, so the owner finds and reads it like any other.
 */
export const VISITOR_DIRECTORIES_FOLDER = 'share-visitors';
