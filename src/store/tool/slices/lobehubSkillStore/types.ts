import type { LobehubSkillAccount } from '@lobechat/types';

/**
 * LobeHub Skill Server connection status
 */
export enum LobehubSkillStatus {
  /** Connected and ready to use */
  CONNECTED = 'connected',
  /** Connecting */
  CONNECTING = 'connecting',
  /** Connection failed or token expired */
  ERROR = 'error',
  /** Not connected */
  NOT_CONNECTED = 'not_connected',
}

/**
 * LobeHub Skill Tool definition (from Market API)
 */
export interface LobehubSkillTool {
  /** Tool description */
  description?: string;
  /** JSON Schema for tool input */
  inputSchema: {
    additionalProperties?: boolean;
    properties?: Record<string, any>;
    required?: string[];
    type: string;
  };
  /** Tool name */
  name: string;
}

/**
 * LobeHub Skill Provider definition (from Market API)
 */
export interface LobehubSkillProvider {
  /** Provider icon URL */
  icon?: string;
  /** Provider ID (e.g., 'linear', 'github') */
  id: string;
  /** Display name */
  name: string;
  /** Whether token refresh is supported */
  refreshSupported?: boolean;
  /** Provider type */
  type?: 'mcp' | 'rest';
}

/**
 * The member whose personal authorization a workspace uses for a provider,
 * instead of an authorization of its own.
 */
export interface LobehubSkillConnectionReference {
  /** The member's display name on the market, when known */
  sourceDisplayName?: string | null;
  /** The member's user id, to look up their workspace profile */
  sourceUserId?: string | null;
}

/**
 * LobeHub Skill Server instance (user-connected provider)
 */
export interface LobehubSkillServer {
  /**
   * Every connected account, the one used by default first. Absent when not
   * known: the server is older, or only the provider's status was read.
   */
  accounts?: LobehubSkillAccount[];
  /** Cache timestamp */
  cachedAt?: number;
  /** Error message */
  errorMessage?: string;
  /** Provider icon URL */
  icon?: string;
  /** Provider ID (e.g., 'linear') */
  identifier: string;
  /** Whether authenticated */
  isConnected: boolean;
  /** Provider display name */
  name: string;
  /** Provider username (e.g., GitHub username) */
  providerUsername?: string;
  /**
   * Workspace only: the connection is a member's personal authorization the
   * workspace keeps using, not one the workspace granted itself.
   */
  reference?: LobehubSkillConnectionReference;
  /**
   * Personal space only: ids of the workspaces that use this authorization, so
   * disconnecting it can say which workspaces lose it.
   */
  referencedByWorkspaceIds?: string[];
  /** Authorized scopes */
  scopes?: string[];
  /** Connection status */
  status: LobehubSkillStatus;
  /** Token expiration time */
  tokenExpiresAt?: string;
  /** Tool list (available after connection) */
  tools?: LobehubSkillTool[];
}

/**
 * Parameters for calling LobeHub Skill tool
 */
export interface CallLobehubSkillToolParams {
  /** Agent the call runs for, so the server checks that agent's connector settings */
  agentId?: string;
  /** Tool arguments */
  args?: Record<string, unknown>;
  /** Provider ID (e.g., 'linear') */
  provider: string;
  /** Tool name */
  toolName: string;
  /** Topic ID from message context (not global active state) */
  topicId?: string;
}

/**
 * Result of calling LobeHub Skill tool
 */
export interface CallLobehubSkillToolResult {
  /** Return data */
  data?: any;
  /** Error message */
  error?: string;
  /** Error code */
  errorCode?: string;
  /** Whether successful */
  success: boolean;
}
