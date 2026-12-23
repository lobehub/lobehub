import { describe, expect, it } from 'vitest';

import type {
  DocumentActivityDigest,
  FeedbackActivityDigest,
  ReceiptActivityDigest,
} from '../collect';
import { deriveSelfReviewSignals } from '../signals';

const createEmptyDocumentActivityForTest = (): DocumentActivityDigest => ({
  ambiguousBucket: [],
  excludedSummary: { count: 0, reasons: [] },
  generalDocumentBucket: [],
  skillBucket: [],
});

const createEmptyFeedbackActivityForTest = (): FeedbackActivityDigest => ({
  neutralCount: 0,
  notSatisfied: [],
  satisfied: [],
});

const createEmptyReceiptActivityForTest = (): ReceiptActivityDigest => ({
  appliedCount: 0,
  duplicateGroups: [],
  failedCount: 0,
  pendingProposalCount: 0,
  recentReceipts: [],
  reviewCount: 0,
});

describe('deriveSelfReviewSignals', () => {
  it('promotes matching review ideas across days into a recurring signal', () => {
    const signals = deriveSelfReviewSignals({
      documentActivity: createEmptyDocumentActivityForTest(),
      feedbackActivity: createEmptyFeedbackActivityForTest(),
      receiptActivity: {
        ...createEmptyReceiptActivityForTest(),
        duplicateGroups: [{ count: 3, key: 'deck-workflow', receiptIds: ['r1', 'r2', 'r3'] }],
      },
      toolActivity: [],
    });

    expect(signals).toContainEqual(
      expect.objectContaining({ kind: 'recurring_review_idea', strength: 'strong' }),
    );
  });

  /**
   * @example
   * A repeated tool is a reusable workflow in proportion to how many topics repeat it: one
   * topic stays weak (an idea), two are medium, three or more are strong.
   */
  it.each([
    [['topic-1'], 'weak'],
    [['topic-1', 'topic-2'], 'medium'],
    [['topic-1', 'topic-2', 'topic-3'], 'strong'],
  ] as const)('grades frequent tool usage in %j as %s', (topicIds, strength) => {
    expect(
      deriveSelfReviewSignals({
        documentActivity: createEmptyDocumentActivityForTest(),
        feedbackActivity: createEmptyFeedbackActivityForTest(),
        receiptActivity: createEmptyReceiptActivityForTest(),
        toolActivity: [
          {
            apiName: 'createDocument',
            failedCount: 0,
            identifier: 'lobe-agent-documents',
            messageIds: ['msg-1', 'msg-2', 'msg-3'],
            sampleArgs: [],
            sampleErrors: [],
            topicIds: [...topicIds],
            totalCount: 3,
          },
        ],
      }),
    ).toContainEqual(expect.objectContaining({ kind: 'frequent_tool_workflow', strength }));
  });

  /**
   * @example
   * Tool-only activity never becomes skill overlap evidence.
   */
  it('does not create skill overlap signals from tool usage alone', () => {
    const signals = deriveSelfReviewSignals({
      documentActivity: createEmptyDocumentActivityForTest(),
      feedbackActivity: createEmptyFeedbackActivityForTest(),
      receiptActivity: createEmptyReceiptActivityForTest(),
      toolActivity: [
        {
          apiName: 'createDocument',
          failedCount: 0,
          identifier: 'lobe-agent-documents',
          messageIds: ['msg-1', 'msg-2', 'msg-3'],
          sampleArgs: [],
          sampleErrors: [],
          topicIds: ['topic-1', 'topic-2'],
          totalCount: 3,
        },
      ],
    });

    expect(signals.map((signal) => signal.kind)).not.toContain('skill_documents_maybe_overlap');
  });

  /**
   * @example
   * Explicit hinted skill document activity should be a medium self-review signal.
   */
  it('creates hinted skill document signals from hintIsSkill document activity', () => {
    expect(
      deriveSelfReviewSignals({
        documentActivity: {
          ambiguousBucket: [],
          excludedSummary: { count: 0, reasons: [] },
          generalDocumentBucket: [],
          skillBucket: [
            {
              agentDocumentId: 'agent-doc-1',
              documentId: 'doc-1',
              hintIsSkill: true,
              reason: 'metadata.agentSignal.hintIsSkill=true',
              title: 'Release workflow skill',
              updatedAt: '2026-05-09T18:10:00.000Z',
            },
          ],
        },
        feedbackActivity: createEmptyFeedbackActivityForTest(),
        receiptActivity: createEmptyReceiptActivityForTest(),
        toolActivity: [],
      }),
    ).toContainEqual(
      expect.objectContaining({
        evidenceRefs: [{ id: 'agent-doc-1', type: 'agent_document' }],
        kind: 'hinted_skill_document_changed',
        strength: 'medium',
      }),
    );
  });

  /**
   * @example
   * Repeated failed tool calls become a repair signal.
   */
  it('creates repeated tool failure signals when failure count crosses the threshold', () => {
    expect(
      deriveSelfReviewSignals({
        documentActivity: createEmptyDocumentActivityForTest(),
        feedbackActivity: createEmptyFeedbackActivityForTest(),
        receiptActivity: createEmptyReceiptActivityForTest(),
        toolActivity: [
          {
            apiName: 'validate',
            failedCount: 2,
            identifier: 'release-note',
            messageIds: ['msg-1', 'msg-2'],
            sampleArgs: [],
            sampleErrors: ['timeout'],
            topicIds: ['topic-1'],
            totalCount: 2,
          },
        ],
      }),
    ).toContainEqual(
      expect.objectContaining({
        kind: 'repeated_tool_failure',
        strength: 'medium',
      }),
    );
  });

  /**
   * @example
   * Ordinary message wording and correction metadata are not durable preference evidence.
   */
  it('does not create durable user preference signals from correction-bearing topics', () => {
    const signals = deriveSelfReviewSignals({
      documentActivity: createEmptyDocumentActivityForTest(),
      feedbackActivity: createEmptyFeedbackActivityForTest(),
      receiptActivity: createEmptyReceiptActivityForTest(),
      toolActivity: [],
      topics: [
        {
          correctionCount: 1,
          correctionIds: ['msg-preference'],
          evidenceRefs: [{ id: 'msg-preference', type: 'message' }],
          highSignalReasons: ['correction'],
          id: 'topic-preference',
          messageCount: 2,
          reviewScore: 3002,
          summary: 'User explicitly asked future summaries to be concise and conclusion-first.',
        },
      ],
    });

    expect(signals.map((signal) => signal.kind)).not.toContain('durable_user_preference');
  });

  /**
   * @example
   * Two skill bucket documents produce an overlap review signal.
   */
  it('creates possible skill overlap signals from multiple skill document events', () => {
    const signals = deriveSelfReviewSignals({
      documentActivity: {
        ambiguousBucket: [],
        excludedSummary: { count: 0, reasons: [] },
        generalDocumentBucket: [],
        skillBucket: [
          {
            agentDocumentId: 'agent-doc-1',
            documentId: 'doc-1',
            hintIsSkill: true,
            reason: 'metadata.agentSignal.hintIsSkill=true',
            updatedAt: '2026-05-09T18:10:00.000Z',
          },
          {
            agentDocumentId: 'agent-doc-2',
            documentId: 'doc-2',
            hintIsSkill: true,
            reason: 'metadata.agentSignal.hintIsSkill=true',
            updatedAt: '2026-05-09T18:20:00.000Z',
          },
        ],
      },
      feedbackActivity: createEmptyFeedbackActivityForTest(),
      receiptActivity: createEmptyReceiptActivityForTest(),
      toolActivity: [],
    });

    expect(signals).toContainEqual(
      expect.objectContaining({
        kind: 'skill_documents_maybe_overlap',
        strength: 'medium',
      }),
    );
  });

  /**
   * @example
   * A single managed skill bundle plus its SKILL.md index should not become consolidate evidence.
   */
  it('does not create overlap signals from one managed skill bundle and its index document', () => {
    const signals = deriveSelfReviewSignals({
      documentActivity: {
        ambiguousBucket: [],
        excludedSummary: { count: 0, reasons: [] },
        generalDocumentBucket: [],
        skillBucket: [
          {
            agentDocumentId: 'skill-bundle-doc',
            documentId: 'doc-bundle',
            hintIsSkill: false,
            reason: 'templateId=agent-skill',
            skillFileType: 'agent-skill',
            title: 'Release note checklist',
            updatedAt: '2026-05-09T18:10:00.000Z',
          },
          {
            agentDocumentId: 'skill-index-doc',
            documentId: 'doc-index',
            hintIsSkill: false,
            reason: 'templateId=skills/index',
            skillFileType: 'skills/index',
            title: 'SKILL.md',
            updatedAt: '2026-05-09T18:10:00.000Z',
          },
        ],
      },
      feedbackActivity: createEmptyFeedbackActivityForTest(),
      receiptActivity: createEmptyReceiptActivityForTest(),
      toolActivity: [],
    });

    expect(signals.map((signal) => signal.kind)).not.toContain('skill_documents_maybe_overlap');
  });

  /**
   * @example
   * Pending receipts should create a suppression-oriented weak signal.
   */
  it('creates pending proposal signals from receipt activity', () => {
    expect(
      deriveSelfReviewSignals({
        documentActivity: createEmptyDocumentActivityForTest(),
        feedbackActivity: createEmptyFeedbackActivityForTest(),
        receiptActivity: {
          appliedCount: 0,
          duplicateGroups: [{ count: 2, key: 'skill:release', receiptIds: ['receipt-1'] }],
          failedCount: 0,
          pendingProposalCount: 1,
          recentReceipts: [
            {
              id: 'receipt-1',
              kind: 'skill',
              status: 'proposed',
              summary: 'Pending release skill refinement.',
            },
          ],
          reviewCount: 1,
        },
        toolActivity: [],
      }),
    ).toContainEqual(
      expect.objectContaining({
        evidenceRefs: [{ id: 'receipt-1', type: 'receipt' }],
        kind: 'pending_related_proposal_exists',
        strength: 'weak',
      }),
    );
  });

  /**
   * @example
   * Existing feedback judgement is a feature only until another bucket creates a signal.
   */
  it('adds satisfaction features without creating standalone feedback signals', () => {
    const feedbackActivity: FeedbackActivityDigest = {
      neutralCount: 0,
      notSatisfied: [
        {
          confidence: 0.91,
          createdAt: '2026-05-09T18:00:00.000Z',
          evidence: 'User was unhappy with repeated validation failures.',
          messageId: 'msg-feedback',
          reason: 'negative correction',
          result: 'not_satisfied',
          topicId: 'topic-1',
        },
      ],
      satisfied: [],
    };

    expect(
      deriveSelfReviewSignals({
        documentActivity: createEmptyDocumentActivityForTest(),
        feedbackActivity,
        receiptActivity: createEmptyReceiptActivityForTest(),
        toolActivity: [],
      }),
    ).toEqual([]);

    expect(
      deriveSelfReviewSignals({
        documentActivity: createEmptyDocumentActivityForTest(),
        feedbackActivity,
        receiptActivity: createEmptyReceiptActivityForTest(),
        toolActivity: [
          {
            apiName: 'validate',
            failedCount: 2,
            identifier: 'release-note',
            messageIds: ['msg-1', 'msg-2'],
            sampleArgs: [],
            sampleErrors: ['timeout'],
            topicIds: ['topic-1'],
            totalCount: 2,
          },
        ],
      })[0].features,
    ).toContainEqual(
      expect.objectContaining({
        confidence: 0.91,
        result: 'not_satisfied',
        type: 'feedback_satisfaction',
      }),
    );
  });
});
