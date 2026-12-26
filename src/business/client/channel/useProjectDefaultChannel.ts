export interface ProjectDefaultChannelState {
  /** The channel the project's conversation happens in; `undefined` when it has none to offer. */
  channelId?: string;
  /** Whether anyone has written in it yet. */
  hasMessages: boolean;
  /** Not known yet: the caller waits instead of showing a home it may replace. */
  loading: boolean;
}

const NONE: ProjectDefaultChannelState = { hasMessages: false, loading: false };

/**
 * The default channel of a project, when its main agent answers there. The default has none, so a
 * project's home starts topics.
 */
export const useProjectDefaultChannel = (
  _projectId: string,
  _mainAgentId: string,
): ProjectDefaultChannelState => NONE;
