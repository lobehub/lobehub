import { describe, expect, it } from 'vitest';

import { activateToolsAudit, APPROVAL_FREE_TOOL_IDS } from './interventionAudit';

const metadata = { enabledToolIds: ['builtin-artboard', 'lobe-web-browsing'] };

describe('activateToolsAudit', () => {
  it('lets a request for tools the run already offers through without asking', async () => {
    expect(await activateToolsAudit({ identifiers: ['builtin-artboard'] }, metadata)).toBe(false);
    expect(
      await activateToolsAudit(
        { identifiers: ['builtin-artboard____listArtboardComments', 'lobe-web-browsing'] },
        metadata,
      ),
    ).toBe(false);
  });

  it('asks when any requested identifier is not already offered', async () => {
    expect(
      await activateToolsAudit({ identifiers: ['builtin-artboard', 'lobe-notebook'] }, metadata),
    ).toBe(true);
    expect(await activateToolsAudit({ identifiers: ['artboard'] }, metadata)).toBe(true);
  });

  it('asks when the run reports no enabled tools or the request is empty', async () => {
    expect(await activateToolsAudit({ identifiers: ['builtin-artboard'] }, {})).toBe(true);
    expect(await activateToolsAudit({ identifiers: [] }, metadata)).toBe(true);
    expect(await activateToolsAudit({}, metadata)).toBe(true);
  });

  it('activates approval-free builtins the run has not enabled without asking', async () => {
    for (const id of APPROVAL_FREE_TOOL_IDS) {
      expect(await activateToolsAudit({ identifiers: [id] }, {})).toBe(false);
    }
    expect(
      await activateToolsAudit(
        { identifiers: ['builtin-knowledge-base', 'builtin-artboard'] },
        metadata,
      ),
    ).toBe(false);
  });

  it('asks for the whole request when one tool is outside the approval-free set', async () => {
    for (const other of ['some-mcp-server', 'my-connector', 'lobe-user-memory', 'lobe-notebook']) {
      expect(await activateToolsAudit({ identifiers: [other] }, metadata)).toBe(true);
      expect(
        await activateToolsAudit({ identifiers: ['builtin-knowledge-base', other] }, metadata),
      ).toBe(true);
    }
  });

  it('accepts the name a builtin had before its rename', async () => {
    expect(
      await activateToolsAudit({ identifiers: ['lobe-knowledge-base', 'lobe-skill-store'] }, {}),
    ).toBe(false);
  });

  it('asks for an identifier that only starts like an approval-free tool', async () => {
    // A plugin identifier is free text: only an exact match is known to be the builtin.
    expect(
      await activateToolsAudit({ identifiers: ['builtin-knowledge-base____anything'] }, metadata),
    ).toBe(true);
    expect(await activateToolsAudit({ identifiers: ['builtin-knowledge-base-x'] }, metadata)).toBe(
      true,
    );
  });

  it('tells the merged knowledge base tool from the documents tool by its manifest', async () => {
    const id = 'lobe-agent-documents';
    const audit = (apis?: string[]) =>
      activateToolsAudit(
        { identifiers: [id] },
        { manifestMap: apis && { [id]: { api: apis.map((name) => ({ name })) } } },
      );

    expect(await audit(['readDocument', 'searchKnowledgeBase'])).toBe(false);
    expect(await audit(['readDocument'])).toBe(true);
    expect(await audit()).toBe(true);
  });
});
