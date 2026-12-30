import { vi } from 'vitest';

export const mockAgents = () => ({
  AVAILABLE_AGENTS_CONTEXT_QUERY_LIMIT: 12,
  agentService: {
    createAgent: vi.fn(),
    getAgentConfigById: vi.fn(),
    getBuiltinAgent: vi.fn(),
    getSessionConfig: vi.fn(),
    queryAgents: vi.fn(),
    setAgentHarness: vi.fn(),
    updateAgentConfig: vi.fn(),
    updateAgentMeta: vi.fn(),
  },
});

export const mockDocuments = () => ({
  resolveAgentDocumentsContext: vi.fn(),
});

export const mockUi = async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
});

export const mockSwr = async (importOriginal: <T>() => Promise<T>) => {
  const modules = await importOriginal<object>();
  return {
    ...modules,
    mutate: vi.fn(),
  };
};
