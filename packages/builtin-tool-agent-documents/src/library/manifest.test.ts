import {
  KnowledgeBaseIdentifier,
  KnowledgeBaseManifest,
} from '@lobechat/builtin-tool-knowledge-base';
import { describe, expect, it } from 'vitest';

import { AgentDocumentsManifest } from '../manifest';
import { AgentDocumentsIdentifier } from '../types';
import { LibraryManifest } from './manifest';
import { resolveAgentDocumentsManifest } from './resolveManifest';
import { LibraryApiName, resolveToolSettingsIdentifier } from './types';

const promptText = (manifest: typeof LibraryManifest) =>
  JSON.stringify(manifest.api) + manifest.systemRole;

describe('LibraryManifest', () => {
  it('offers every API once, under the identifier of the documents tool', () => {
    const names = LibraryManifest.api.map(({ name }) => name);

    expect(LibraryManifest.identifier).toBe(AgentDocumentsManifest.identifier);
    expect(names.sort()).toEqual(Object.values(LibraryApiName).sort());
    expect(new Set(names).size).toBe(names.length);
  });

  it('never sends the model to an API it no longer has', () => {
    for (const name of ['viewKnowledgeBase', 'readKnowledge', 'updateDocument'])
      expect(promptText(LibraryManifest)).not.toContain(name);
  });

  it('costs the model less than the two tools it replaces', () => {
    const separate =
      promptText(AgentDocumentsManifest).length + promptText(KnowledgeBaseManifest).length;

    expect(promptText(LibraryManifest).length).toBeLessThan(separate * 0.7);
  });

  it('still registers what the agent writes as its output', () => {
    const work = (manifest: typeof LibraryManifest) =>
      Object.fromEntries(manifest.api.flatMap(({ name, work }) => (work ? [[name, work]] : [])));

    expect(work(LibraryManifest)).toEqual(work(AgentDocumentsManifest));
  });

  it('is used only when the run merges the two tools', () => {
    expect(resolveAgentDocumentsManifest({ libraryToolsMerged: true })).toBe(LibraryManifest);
    expect(resolveAgentDocumentsManifest({})).toBe(AgentDocumentsManifest);
  });
});

describe('resolveToolSettingsIdentifier', () => {
  it('keeps the knowledge-base switches in charge of what the documents tool took over', () => {
    const resolve = (apiName: string) =>
      resolveToolSettingsIdentifier(AgentDocumentsIdentifier, apiName);

    expect(resolve('deleteKnowledgeBase')).toBe(KnowledgeBaseIdentifier);
    expect(resolve('removeDocument')).toBe(AgentDocumentsIdentifier);
    expect(resolveToolSettingsIdentifier('some-tool', 'addFiles')).toBe('some-tool');
  });
});
