export const WRAPPED_LOCAL_SCHEMA_VERSION = 'lobehub.wrapped.local.v1' as const;
export const WRAPPED_DEFAULT_YEAR = 2026;

export type LocalAgentCategory = 'cli' | 'desktop' | 'ide';

export interface LocalWrappedAgentRecord {
  activeDays: number;
  brandKey: string;
  category: LocalAgentCategory;
  configUnits: number;
  dataBytes: number;
  dataPathLabel: string;
  displayName: string;
  estimatedTokens: number;
  firstActiveAt: string | null;
  hasBinary: boolean;
  id: string;
  lastActiveAt: string | null;
  lateNightSessions: number;
  sessions: number;
  subagentRuns: number;
  toolCalls: number;
  userTurns: number;
}

export interface LocalWrappedStorySignal {
  agentId: string;
  cachedInputTokens: number;
  daily: {
    date: string;
    model: string;
    tokens: number;
    turns: number;
  }[];
  hourlyTokens: number[];
  latestDawnTime: string | null;
  maxStepsSingleRun: number;
  midnightNights: number;
  models: {
    model: string;
    weight: number;
  }[];
  topTools: {
    calls: number;
    name: string;
  }[];
  weekly: {
    models: { model: string; weight: number }[];
    weekIndex: number;
  }[];
}

export interface LocalWrappedUploadPayload {
  agents: LocalWrappedAgentRecord[];
  handleLabel?: string;
  platform?: string;
  scannedAt: string;
  schemaVersion: typeof WRAPPED_LOCAL_SCHEMA_VERSION;
  stories?: LocalWrappedStorySignal[];
  timezone?: string;
  year: number;
}

export interface PublishedWrappedSnapshot {
  authenticated: boolean;
  expiresAt: string;
  id: string;
  path: string;
  url: string;
  year: number;
}
