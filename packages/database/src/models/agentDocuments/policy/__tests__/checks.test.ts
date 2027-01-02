// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  AgentAccess,
  type AgentDocumentWithRules,
  DocumentLoadFormat,
  DocumentLoadPosition,
  DocumentLoadRule,
  PolicyLoad,
} from '../../types';
import {
  canAutoLoadDocument,
  canDeleteDocument,
  canListDocument,
  canReadDocument,
  canWriteDocument,
  composeToolPolicyUpdate,
  isLoadableDocument,
  normalizePolicy,
  parseLoadRules,
  resolveDocumentAudience,
  resolveDocumentLoadPosition,
  sortByLoadRulePriority,
} from '..';

describe('agentDocuments checks', () => {
  it('normalizes policy with defaults and load rule fallbacks', () => {
    const policy = normalizePolicy(DocumentLoadPosition.BEFORE_SYSTEM, {
      priority: 2,
      maxTokens: 100,
    });

    expect(policy.context?.position).toBe(DocumentLoadPosition.BEFORE_SYSTEM);
    expect(policy.context?.priority).toBe(2);
    expect(policy.context?.maxTokens).toBe(100);
    expect(policy.context?.policyLoadFormat).toBe(DocumentLoadFormat.RAW);
    expect(policy.context?.rule).toBe(DocumentLoadRule.ALWAYS);
  });

  it('composes tool policy update with mode-derived autoload access', () => {
    const composed = composeToolPolicyUpdate(
      { context: { priority: 1, loadMode: 'always' } },
      {
        mode: 'manual',
        policyLoadFormat: 'file',
        rule: 'by-keywords',
        keywords: ['risk'],
      },
    );

    expect(composed.policyLoad).toBe(PolicyLoad.DISABLED);
    expect(composed.policyLoadFormat).toBe(DocumentLoadFormat.FILE);
    expect(composed.policyLoadRule).toBe(DocumentLoadRule.BY_KEYWORDS);
    expect(composed.policy.context?.keywords).toEqual(['risk']);
  });

  describe('audience', () => {
    it('narrows a document to its owner when it becomes always-loaded', () => {
      const { policy } = composeToolPolicyUpdate(null, { mode: 'always' }, PolicyLoad.PROGRESSIVE);

      expect(policy.context?.audience).toBe('private');
      expect(resolveDocumentAudience(policy)).toBe('private');
    });

    it('keeps an audience somebody chose', () => {
      expect(
        composeToolPolicyUpdate(null, { audience: 'all', mode: 'always' }, PolicyLoad.PROGRESSIVE)
          .policy.context?.audience,
      ).toBe('all');
      expect(
        composeToolPolicyUpdate(
          { context: { audience: 'all' } },
          { mode: 'always' },
          PolicyLoad.PROGRESSIVE,
        ).policy.context?.audience,
      ).toBe('all');
    });

    it('leaves a document that already loads everywhere alone', () => {
      const repeated = composeToolPolicyUpdate(null, { mode: 'always' }, PolicyLoad.ALWAYS);
      const capped = composeToolPolicyUpdate(null, { maxTokens: 500 }, PolicyLoad.ALWAYS);

      expect(repeated.policy.context).not.toHaveProperty('audience');
      expect(capped.policy.context).not.toHaveProperty('audience');
      expect(resolveDocumentAudience(capped.policy)).toBe('all');
    });

    it('treats an unknown audience from a tool call as none given', () => {
      const { policy } = composeToolPolicyUpdate(
        null,
        { audience: 'everyone' as 'all', mode: 'always' },
        PolicyLoad.PROGRESSIVE,
      );

      expect(policy.context?.audience).toBe('private');
    });
  });

  it('resolves document position from policyLoadPosition fallback', () => {
    expect(
      resolveDocumentLoadPosition({
        policy: { context: {} },
        policyLoadPosition: DocumentLoadPosition.AFTER_KNOWLEDGE,
      }),
    ).toBe(DocumentLoadPosition.AFTER_KNOWLEDGE);

    expect(
      resolveDocumentLoadPosition({
        policy: null,
        policyLoadPosition: undefined as any,
      }),
    ).toBe(DocumentLoadPosition.BEFORE_FIRST_USER);
  });

  it('composes tool policy with rule/format from existing context when not in rule', () => {
    const composed = composeToolPolicyUpdate(
      { context: { policyLoadFormat: DocumentLoadFormat.FILE, rule: DocumentLoadRule.BY_REGEXP } },
      {},
    );

    expect(composed.policyLoadFormat).toBe(DocumentLoadFormat.FILE);
    expect(composed.policyLoadRule).toBe(DocumentLoadRule.BY_REGEXP);
  });

  it('parses load rules and resolves document position', () => {
    const doc = {
      policy: {
        context: {
          keywordMatchMode: 'all' as const,
          keywords: ['alpha'],
          maxTokens: 42,
          position: DocumentLoadPosition.AFTER_KNOWLEDGE,
          priority: 3,
          regexp: 'alpha',
          rule: DocumentLoadRule.BY_REGEXP,
        },
      },
      policyLoadPosition: DocumentLoadPosition.BEFORE_FIRST_USER,
      policyLoadRule: DocumentLoadRule.ALWAYS,
    };

    expect(parseLoadRules(doc).rule).toBe(DocumentLoadRule.BY_REGEXP);
    expect(resolveDocumentLoadPosition(doc)).toBe(DocumentLoadPosition.AFTER_KNOWLEDGE);
  });

  it('sorts documents by load rule priority ascending', () => {
    const lowPriority = { loadRules: { priority: 5 } } as unknown as AgentDocumentWithRules;
    const highPriority = { loadRules: { priority: 1 } } as unknown as AgentDocumentWithRules;
    const defaultPriority = { loadRules: {} } as unknown as AgentDocumentWithRules;

    const sorted = sortByLoadRulePriority([lowPriority, highPriority, defaultPriority]);

    expect(sorted.map((item) => item.loadRules.priority)).toEqual([1, 5, undefined]);
  });

  it('applies composable permission checks', () => {
    const fullAccessDoc = {
      accessSelf:
        AgentAccess.EXECUTE |
        AgentAccess.LIST |
        AgentAccess.READ |
        AgentAccess.WRITE |
        AgentAccess.DELETE,
      policyLoad: PolicyLoad.ALWAYS,
    };

    expect(canListDocument(fullAccessDoc)).toBe(true);
    expect(canReadDocument(fullAccessDoc)).toBe(true);
    expect(canWriteDocument(fullAccessDoc)).toBe(true);
    expect(canDeleteDocument(fullAccessDoc)).toBe(true);
    expect(canAutoLoadDocument(fullAccessDoc)).toBe(true);
    expect(isLoadableDocument(fullAccessDoc)).toBe(true);

    const noReadDoc = {
      accessSelf: AgentAccess.LIST,
      policyLoad: PolicyLoad.ALWAYS,
    };

    expect(isLoadableDocument(noReadDoc)).toBe(false);
  });

  it('treats progressive policyLoad as auto-loadable', () => {
    const progressiveDoc = {
      accessSelf:
        AgentAccess.EXECUTE |
        AgentAccess.LIST |
        AgentAccess.READ |
        AgentAccess.WRITE |
        AgentAccess.DELETE,
      policyLoad: PolicyLoad.PROGRESSIVE,
    };

    expect(canAutoLoadDocument(progressiveDoc)).toBe(true);
    expect(isLoadableDocument(progressiveDoc)).toBe(true);
  });

  it('composes tool policy update with progressive mode', () => {
    const composed = composeToolPolicyUpdate(null, {
      mode: 'progressive',
      rule: 'always',
    });

    expect(composed.policyLoad).toBe(PolicyLoad.PROGRESSIVE);
  });

  it('preserves existing policyLoad when rule.mode is omitted', () => {
    const composed = composeToolPolicyUpdate(
      { context: { loadMode: undefined } },
      { rule: 'by-keywords', keywords: ['test'] },
      PolicyLoad.PROGRESSIVE,
    );

    expect(composed.policyLoad).toBe(PolicyLoad.PROGRESSIVE);
    expect(composed.policyLoadRule).toBe(DocumentLoadRule.BY_KEYWORDS);
  });

  it('preserves existing progressive loadMode in policy context', () => {
    const composed = composeToolPolicyUpdate(
      { context: { loadMode: 'progressive' } },
      { rule: 'by-keywords', keywords: ['test'] },
    );

    expect(composed.policyLoad).toBe(PolicyLoad.PROGRESSIVE);
    expect(composed.policy.context?.loadMode).toBe('progressive');
  });

  it('overrides policyLoad when rule.mode is explicitly set', () => {
    const composed = composeToolPolicyUpdate(
      { context: { loadMode: 'progressive' } },
      { mode: 'always', rule: 'always' },
      PolicyLoad.PROGRESSIVE,
    );

    expect(composed.policyLoad).toBe(PolicyLoad.ALWAYS);
    expect(composed.policy.context?.loadMode).toBe('always');
  });

  it('defaults to ALWAYS when no mode, no context, no existingPolicyLoad', () => {
    const composed = composeToolPolicyUpdate(null, { rule: 'always' });

    expect(composed.policyLoad).toBe(PolicyLoad.ALWAYS);
  });
});
