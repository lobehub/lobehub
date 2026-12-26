import { AgentDocumentsManifest, LibraryManifest } from '@lobechat/builtin-tool-agent-documents';
import { CalculatorManifest } from '@lobechat/builtin-tool-calculator';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBuiltinToolApi } from './useBuiltinToolApi';

const mocks = vi.hoisted(() => ({ enabled: true }));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { enableAgentKnowledgeSpace: () => mocks.enabled },
  useServerConfigStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/tool', () => ({
  useToolStore: (selector: (s: unknown) => unknown) =>
    selector({
      builtinTools: [AgentDocumentsManifest, CalculatorManifest].map((manifest) => ({
        identifier: manifest.identifier,
        manifest,
      })),
    }),
}));

const names = (identifier: string) =>
  renderHook(() => useBuiltinToolApi(identifier)).result.current?.map((api) => api.name);

describe('useBuiltinToolApi', () => {
  beforeEach(() => {
    mocks.enabled = true;
  });

  it('lists what the merged knowledge base tool can do', () => {
    expect(names(AgentDocumentsManifest.identifier)).toEqual(
      LibraryManifest.api.map((api) => api.name),
    );
  });

  it('lists the documents tool alone when the merge is off', () => {
    mocks.enabled = false;
    expect(names(AgentDocumentsManifest.identifier)).toEqual(
      AgentDocumentsManifest.api.map((api) => api.name),
    );
  });

  it('leaves every other tool as it is', () => {
    expect(names(CalculatorManifest.identifier)).toEqual(
      CalculatorManifest.api.map((api) => api.name),
    );
    expect(names('unknown-tool')).toBeUndefined();
  });
});
