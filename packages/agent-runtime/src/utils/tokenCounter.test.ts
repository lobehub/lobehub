import type { MessageContextAccounting, UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_MAX_CONTEXT,
  DEFAULT_THRESHOLD_RATIO,
  getCompressionThreshold,
  getKeepRecentTokens,
  shouldCompress,
  shouldCompressAfterContextBuild,
} from './tokenCounter';

// Test fixtures only set the fields shouldCompress / countContextTokens read.
const mkMsg = (m: Partial<UIChatMessage> & { role: UIChatMessage['role'] }): UIChatMessage =>
  ({
    content: '',
    createdAt: 0,
    id: 'm',
    updatedAt: 0,
    ...m,
  }) as UIChatMessage;

describe('tokenCounter', () => {
  describe('getCompressionThreshold', () => {
    it('should use default values', () => {
      const threshold = getCompressionThreshold();
      expect(threshold).toBe(Math.floor(DEFAULT_MAX_CONTEXT * DEFAULT_THRESHOLD_RATIO));
      expect(threshold).toBe(500_000); // 1M * 0.5
    });

    it('should use custom maxWindowToken', () => {
      const threshold = getCompressionThreshold({ maxWindowToken: 200_000 });
      expect(threshold).toBe(100_000); // 200k * 0.5
    });

    it.each([0, -1, undefined])('should use the default window when it is %s', (maxWindowToken) => {
      expect(getCompressionThreshold({ maxWindowToken })).toBe(500_000);
    });

    it('should use custom thresholdRatio', () => {
      const threshold = getCompressionThreshold({ thresholdRatio: 0.5 });
      expect(threshold).toBe(500_000); // 1M * 0.5
    });

    it('should use both custom values', () => {
      const threshold = getCompressionThreshold({
        maxWindowToken: 100_000,
        thresholdRatio: 0.8,
      });
      expect(threshold).toBe(80_000); // 100k * 0.8
    });

    it('should floor the result', () => {
      const threshold = getCompressionThreshold({
        maxWindowToken: 100,
        thresholdRatio: 0.33,
      });
      expect(threshold).toBe(33); // floor(100 * 0.33) = 33
    });

    describe('threshold source priority', () => {
      it('keeps a 200k-window model at 100k when its card sets no ratio', () => {
        expect(getCompressionThreshold({ maxWindowToken: 200_000 })).toBe(100_000);
      });

      it('uses the model-bank ratio over the default ratio', () => {
        expect(getCompressionThreshold({ maxWindowToken: 200_000, modelThresholdRatio: 0.8 })).toBe(
          160_000,
        );
      });

      it('lets an explicit caller ratio override the model ratio', () => {
        expect(
          getCompressionThreshold({
            maxWindowToken: 200_000,
            modelThresholdRatio: 0.8,
            thresholdRatio: 0.65,
          }),
        ).toBe(130_000);
      });

      it('follows a custom model window from the database (400k → 200k, not 64k)', () => {
        expect(getCompressionThreshold({ maxWindowToken: 400_000 })).toBe(200_000);
      });

      it('falls back to the default window × 0.5 when the window is unknown', () => {
        expect(getCompressionThreshold({ maxWindowToken: undefined })).toBe(500_000);
        expect(getCompressionThreshold({ maxWindowToken: 0 })).toBe(500_000);
      });

      it.each([0, -0.2, 1.5, Number.NaN])('ignores an out-of-range model ratio %s', (ratio) => {
        expect(
          getCompressionThreshold({ maxWindowToken: 200_000, modelThresholdRatio: ratio }),
        ).toBe(100_000);
      });
    });
  });

  describe('shouldCompress', () => {
    // Regression: Attachments are previewed instead of triggering
    // compression, which would drop their content from older messages.
    it('previews attachments instead of compressing for attachment text', () => {
      const paper = 'Salt gland development in Limonium bicolor. '.repeat(2000);
      const fileItem = { fileType: 'application/pdf', name: 'paper.pdf', size: paper.length };
      const messages = ['old', 'mid', 'new'].map((id) =>
        mkMsg({
          content: `summarize ${id}`,
          fileList: [{ ...fileItem, content: paper, id: `file-${id}`, url: '' }],
          id,
          role: 'user',
        }),
      );

      const result = shouldCompress(messages, { maxWindowToken: 64_000 });

      expect(result.needsCompression).toBe(false);
      expect(result.attachmentPreviewFileIds.sort()).toEqual(['file-mid', 'file-new', 'file-old']);
    });

    it('should return needsCompression=false when under threshold', () => {
      const result = shouldCompress([mkMsg({ role: 'user', content: 'Hi' })]);

      expect(result.needsCompression).toBe(false);
      expect(result.currentTokenCount).toBeGreaterThan(0);
      expect(result.threshold).toBe(500_000); // 1M * 0.5
    });

    it('should return needsCompression=true when over threshold', () => {
      const result = shouldCompress([
        mkMsg({
          role: 'assistant',
          metadata: { usage: { totalOutputTokens: 550_000 } as any } as any,
        }),
      ]);

      expect(result.needsCompression).toBe(true);
      expect(result.currentTokenCount).toBe(550_000);
      expect(result.threshold).toBe(500_000); // 1M * 0.5
    });

    it('should return needsCompression=true when raw count is at threshold (drift pushes over)', () => {
      // 1.25× default drift multiplier means raw==threshold → adjusted > threshold
      // → compression fires. This is intentional: we want to compress before the
      // upstream tokenizer overflows the model's context window.
      const result = shouldCompress([
        mkMsg({
          role: 'assistant',
          metadata: { usage: { totalOutputTokens: 500_000 } as any } as any,
        }),
      ]);

      expect(result.needsCompression).toBe(true);
      expect(result.currentTokenCount).toBe(500_000);
    });

    it('should NOT trigger at threshold when driftMultiplier is 1', () => {
      // Disabling drift restores strict "raw > threshold" semantics
      const result = shouldCompress(
        [
          mkMsg({
            role: 'assistant',
            metadata: { usage: { totalOutputTokens: 500_000 } as any } as any,
          }),
        ],
        { driftMultiplier: 1 },
      );

      expect(result.needsCompression).toBe(false);
      expect(result.currentTokenCount).toBe(500_000);
    });

    it('should use custom options', () => {
      const result = shouldCompress(
        [
          mkMsg({
            role: 'assistant',
            metadata: { usage: { totalOutputTokens: 50_000 } as any } as any,
          }),
        ],
        {
          maxWindowToken: 60_000,
          thresholdRatio: 0.75,
        },
      );

      // threshold = 60k * 0.75 = 45k, current = 50k > 45k
      expect(result.needsCompression).toBe(true);
      expect(result.threshold).toBe(45_000);
    });

    it('should handle empty messages', () => {
      const result = shouldCompress([]);

      expect(result.needsCompression).toBe(false);
      expect(result.currentTokenCount).toBe(0);
    });

    // Bug B: tool definitions also occupy the input window, so a
    // message payload that fits when tools are absent can overflow once tool
    // definitions are accounted for. Without this, compression only fires on
    // message size and leaves the tool budget to silently push the request
    // past the model's context window (openrouter "ExceededContextWindow").
    it('should count tool definition tokens against the budget', () => {
      const messages = [
        mkMsg({
          role: 'assistant',
          metadata: { usage: { totalOutputTokens: 50_000 } as any } as any,
        }),
      ];
      const options = { driftMultiplier: 1, maxWindowToken: 100_000, thresholdRatio: 0.6 };

      const withoutTools = shouldCompress(messages, options);
      expect(withoutTools.needsCompression).toBe(false);

      // A chunky tool manifest (~20K tokens of JSON) should push us over.
      const bigTool = {
        function: {
          description: 'x'.repeat(80_000),
          name: 'big_tool',
          parameters: { properties: {}, type: 'object' },
        },
        type: 'function',
      };
      const withTools = shouldCompress(messages, { ...options, tools: [bigTool] });

      expect(withTools.needsCompression).toBe(true);
      expect(withTools.currentTokenCount).toBeGreaterThan(withoutTools.currentTokenCount);
    });

    it('should NOT trigger compression when only a single oversized user message exceeds threshold', () => {
      // Single user prompt larger than the 100k threshold (200k * 0.5)
      const hugeUser = mkMsg({ content: 'error log line '.repeat(40_000), id: 'u1', role: 'user' });

      const result = shouldCompress([hugeUser], { driftMultiplier: 1, maxWindowToken: 200_000 });

      expect(result.currentTokenCount).toBeGreaterThan(100_000);
      expect(result.needsCompression).toBe(false);
    });

    it('should NOT re-compress on every small tool turn after an oversized user message until compressible delta meets threshold', () => {
      // Threshold = 100k (200k * 0.5), minCompressibleTokens = max(15k, 8k) = 15k
      const hugeUser = mkMsg({ content: 'error log line '.repeat(40_000), id: 'u1', role: 'user' });
      const smallAssistant = mkMsg({
        id: 'a1',
        metadata: { usage: { totalOutputTokens: 1_000 } as any } as any,
        role: 'assistant',
      });
      const smallTool = mkMsg({ content: 'ok '.repeat(500), id: 't1', role: 'tool' });

      const smallDelta = shouldCompress([hugeUser, smallAssistant, smallTool], {
        driftMultiplier: 1,
        maxWindowToken: 200_000,
      });
      expect(smallDelta.currentTokenCount).toBeGreaterThan(100_000);
      expect(smallDelta.needsCompression).toBe(false);

      // Once compressible history accumulates >= 15k tokens, compression fires normally
      const bigAssistant = mkMsg({
        id: 'a2',
        metadata: { usage: { totalOutputTokens: 16_000 } as any } as any,
        role: 'assistant',
      });
      const enoughDelta = shouldCompress([hugeUser, smallAssistant, smallTool, bigAssistant], {
        driftMultiplier: 1,
        maxWindowToken: 200_000,
      });
      expect(enoughDelta.needsCompression).toBe(true);
    });

    it('should NOT treat a single existing compressedGroup plus oversized user message as compressible delta', () => {
      const existingSummary = mkMsg({
        content: 'summary '.repeat(5_000),
        id: 'cg1',
        role: 'compressedGroup',
      });
      const hugeUser = mkMsg({ content: 'error log line '.repeat(40_000), id: 'u1', role: 'user' });
      const smallAssistant = mkMsg({
        id: 'a1',
        metadata: { usage: { totalOutputTokens: 2_000 } as any } as any,
        role: 'assistant',
      });

      const result = shouldCompress([existingSummary, hugeUser, smallAssistant], {
        driftMultiplier: 1,
        maxWindowToken: 200_000,
        thresholdRatio: 0.65,
      });
      expect(result.currentTokenCount).toBeGreaterThan(130_000);
      expect(result.needsCompression).toBe(false);
    });

    it('should NOT trigger compression when oversized tool definitions alone push tiny history over threshold', () => {
      const hugeTool = {
        function: {
          description: 'x'.repeat(700_000),
          name: 'huge_mcp_tool',
          parameters: { properties: {}, type: 'object' },
        },
        type: 'function',
      };
      const messages = [
        mkMsg({ content: 'hi', id: 'u1', role: 'user' }),
        mkMsg({
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 1_000 } as any } as any,
          role: 'assistant',
        }),
      ];

      const result = shouldCompress(messages, {
        driftMultiplier: 1,
        maxWindowToken: 200_000,
        tools: [hugeTool],
      });
      expect(result.currentTokenCount).toBeGreaterThan(100_000);
      expect(result.needsCompression).toBe(false);
    });

    it('should still allow compressing multiple existing compressedGroups when they exceed the compressible floor', () => {
      const cg1 = mkMsg({
        content: 'old summary '.repeat(5_000),
        id: 'cg1',
        role: 'compressedGroup',
      });
      const cg2 = mkMsg({
        content: 'newer summary '.repeat(5_000),
        id: 'cg2',
        role: 'compressedGroup',
      });
      const user = mkMsg({ content: 'continue', id: 'u1', role: 'user' });

      const result = shouldCompress([cg1, cg2, user], {
        driftMultiplier: 1,
        maxWindowToken: 30_000,
        thresholdRatio: 0.5,
      });
      expect(result.needsCompression).toBe(true);
    });
  });

  describe('shouldCompressAfterContextBuild', () => {
    const mkAccounting = (overrides: {
      system?: number;
      tools?: number;
      total: number;
    }): MessageContextAccounting => ({
      bySource: {
        content: Math.max(0, overrides.total - (overrides.system ?? 0) - (overrides.tools ?? 0)),
        fileContext: 0,
        reasoning: 0,
        thoughtSignature: 0,
        toolCallId: 0,
        toolCalls: 0,
        toolDefinition: overrides.tools ?? 0,
      },
      estimator: 'tokenx',
      media: { audio: 0, image: 0, video: 0 },
      messageCount: 3,
      system: overrides.system ?? 0,
      total: overrides.total,
    });

    it('triggers compression when CE injections (system/docs/tools) push sub-threshold messages over threshold', () => {
      // Raw messages are only ~70k (< 100k), but CE injects 35k of system + tools → 105k > 100k
      const messages = [
        mkMsg({ content: 'Start task', id: 'u1', role: 'user' }),
        mkMsg({
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 70_000 } as any } as any,
          role: 'assistant',
        }),
      ];

      const result = shouldCompressAfterContextBuild({
        contextAccounting: mkAccounting({ system: 20_000, tools: 15_000, total: 105_000 }),
        messages,
        options: { driftMultiplier: 1, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      });

      expect(result.needsCompression).toBe(true);
      expect(result.currentTokenCount).toBe(105_000);
    });

    it('skips compression when CE trimming/truncation brings oversized raw messages back under threshold', () => {
      // Raw messages look like 110k (> 100k), but CE staleToolResultTrim / historyTruncate shrinks them to 60k
      const messages = [
        mkMsg({ content: 'Start task', id: 'u1', role: 'user' }),
        mkMsg({
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 110_000 } as any } as any,
          role: 'assistant',
        }),
      ];

      const result = shouldCompressAfterContextBuild({
        contextAccounting: mkAccounting({ system: 5_000, tools: 5_000, total: 60_000 }),
        messages,
        options: { driftMultiplier: 1, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      });

      expect(result.needsCompression).toBe(false);
      expect(result.currentTokenCount).toBe(60_000);
    });

    it('prevents repeated compression when oversized latest user message plus tiny tool delta exceeds threshold', () => {
      const messages = [
        mkMsg({ content: 'error log line '.repeat(40_000), id: 'u1', role: 'user' }),
        mkMsg({
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 2_000 } as any } as any,
          role: 'assistant',
        }),
      ];

      const result = shouldCompressAfterContextBuild({
        contextAccounting: mkAccounting({ system: 3_000, tools: 2_000, total: 145_000 }),
        messages,
        options: { driftMultiplier: 1, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      });

      expect(result.needsCompression).toBe(false);
    });

    it('prevents repeated compression when system and tool definitions alone dominate over threshold', () => {
      // Total 105k > 100k, but system (30k) + tools (65k) = 95k leaves only 10k assembled conversation (< 15k floor)
      const messages = [
        mkMsg({ content: 'hi', id: 'u1', role: 'user' }),
        mkMsg({
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 30_000 } as any } as any,
          role: 'assistant',
        }),
      ];

      const result = shouldCompressAfterContextBuild({
        contextAccounting: mkAccounting({ system: 30_000, tools: 65_000, total: 105_000 }),
        messages,
        options: { driftMultiplier: 1, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      });

      expect(result.needsCompression).toBe(false);
    });

    describe('kept recent tail', () => {
      const step = (id: string, tokens: number) =>
        mkMsg({
          id,
          metadata: { usage: { totalOutputTokens: tokens } as any } as any,
          role: 'assistant',
        });
      /** An older step to summarize followed by a newer step the tail can keep. */
      const messagesWithHistory = (olderTokens: number, newestTokens: number) => [
        mkMsg({ content: 'hi', id: 'u1', role: 'user' }),
        step('a1', olderTokens),
        step('a2', newestTokens),
      ];
      const check = (olderTokens: number, newestTokens: number, keepRecentTokens?: number) =>
        shouldCompressAfterContextBuild({
          contextAccounting: mkAccounting({ system: 40_000, total: 105_000 }),
          messages: messagesWithHistory(olderTokens, newestTokens),
          options: {
            driftMultiplier: 1,
            keepRecentTokens,
            maxWindowToken: 200_000,
            thresholdRatio: 0.5,
          },
        }).needsCompression;

      it('skips when the history beyond the kept tail is below the compressible floor', () => {
        // 25k of history: the 15k floor is met without a tail, but a kept 10k step
        // leaves only 15k - 1 to summarize.
        expect(check(14_999, 10_000)).toBe(true);
        expect(check(14_999, 10_000, 20_000)).toBe(false);
      });

      it('compresses once the history beyond the kept tail clears the floor', () => {
        // Floor is 15k (15% of the 100k threshold).
        expect(check(15_000, 10_000, 20_000)).toBe(true);
      });

      it('subtracts nothing when the newest step alone exceeds the tail budget', () => {
        // The cut keeps no tail, so the whole 20k is summarized and clears the
        // 15k floor even though it is within a 20k budget of it.
        expect(check(5000, 15_000, 8000)).toBe(true);
      });
    });
  });

  describe('getKeepRecentTokens', () => {
    it('defaults to 8k when the threshold leaves room for it', () => {
      expect(getKeepRecentTokens(100_000)).toBe(DEFAULT_KEEP_RECENT_TOKENS);
    });

    it('caps the kept tail at 15% of the compression threshold', () => {
      expect(getKeepRecentTokens(16_000)).toBe(2400);
      expect(getKeepRecentTokens(100_000, 50_000)).toBe(15_000);
    });

    it('honors an explicit zero to keep only the latest user message', () => {
      expect(getKeepRecentTokens(100_000, 0)).toBe(0);
    });
  });
});
