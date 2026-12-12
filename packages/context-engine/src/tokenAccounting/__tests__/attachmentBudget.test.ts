import { filesPrompts } from '@lobechat/prompts';
import type { ChatFileItem, UIChatMessage } from '@lobechat/types';
import { estimateTokenCount } from 'tokenx';
import { describe, expect, it } from 'vitest';

import { planAttachmentPreviews } from '../attachmentBudget';
import { DEFAULT_DRIFT_MULTIPLIER } from '../index';

const paper = (seed: string) =>
  `${seed}: salt gland development in Limonium bicolor under saline stress. `.repeat(600);

const mkFile = (id: string, content: string): ChatFileItem => ({
  content,
  fileType: 'application/pdf',
  id,
  name: `${id}.pdf`,
  size: content.length,
  url: `https://example.com/${id}.pdf`,
});

const mkUser = (id: string, files: ChatFileItem[]): UIChatMessage =>
  ({
    content: `summarize ${id}`,
    createdAt: 0,
    fileList: files,
    id,
    role: 'user',
    updatedAt: 0,
  }) as UIChatMessage;

const mkAssistant = (id: string, content: string): UIChatMessage =>
  ({ content, createdAt: 0, id, role: 'assistant', updatedAt: 0 }) as UIChatMessage;

const paperTokens = estimateTokenCount(paper('p'));
/** Room for about `papers` full papers, drift included. */
const thresholdFor = (papers: number) => Math.ceil(paperTokens * papers * DEFAULT_DRIFT_MULTIPLIER);

describe('planAttachmentPreviews', () => {
  it('previews nothing when every attachment fits', () => {
    const messages = [mkUser('m1', [mkFile('f1', paper('a'))])];

    const plan = planAttachmentPreviews({ messages, threshold: thresholdFor(3) });

    expect(plan.previewFileIds.size).toBe(0);
  });

  // Regression: previews used to be fitted to the room left on each step, newest inlined first.
  // As tool results grew, one more (older) file flipped from inline to a preview on a later
  // step, rewriting that message's `<files_info>` and busting the provider prompt cache from
  // there on (production: a file in message 1 flipped at call 31 of an operation).
  it('keeps each attachment rendered the same way as the conversation grows', () => {
    const files = [mkFile('f1', paper('a')), mkFile('f2', paper('b'))];
    const history = [mkUser('m1', [files[0]]), mkUser('m2', [files[1]])];
    const threshold = thresholdFor(1.6);
    const render = (previewFileIds: Set<string>) =>
      filesPrompts({ canReadAttachment: true, fileList: files, previewFileIds });

    const earlier = planAttachmentPreviews({ messages: history, threshold });
    const later = planAttachmentPreviews({
      messages: [...history, mkAssistant('a1', paper('tool output').slice(0, 30_000))],
      threshold,
    });

    expect([...later.previewFileIds].sort()).toEqual([...earlier.previewFileIds].sort());
    expect(render(later.previewFileIds)).toBe(render(earlier.previewFileIds));
  });

  // Attachment text must not push the request over the compression threshold, because
  // compression drops older attachments. Once they do not all fit, every one is previewed.
  it('previews every attachment once they do not all fit under the threshold', () => {
    const messages = [
      mkUser('m1', [mkFile('small', paper('a').slice(0, 20_000))]),
      mkUser('m2', [mkFile('f2', paper('b'))]),
      mkUser('m3', [mkFile('f3', paper('c'))]),
    ];
    const threshold = thresholdFor(2);

    const plan = planAttachmentPreviews({ messages, threshold });

    expect([...plan.previewFileIds].sort()).toEqual(['f2', 'f3', 'small']);
    expect(plan.accounting.adjustedTotal).toBeLessThanOrEqual(threshold);
  });

  it('never previews attachments shorter than a preview', () => {
    const short = 'tiny note';
    const messages = [
      mkUser('m1', [mkFile('short', short)]),
      mkUser('m2', [mkFile('f2', paper('b'))]),
    ];

    const plan = planAttachmentPreviews({ messages, threshold: thresholdFor(0.2) });

    expect(plan.previewFileIds.has('short')).toBe(false);
    expect(plan.previewFileIds.has('f2')).toBe(true);
  });

  it('previews every candidate and reports the overflow when text alone exceeds the threshold', () => {
    const messages = [
      { ...mkUser('m1', [mkFile('f1', paper('a'))]), content: paper('chat').repeat(3) },
      mkUser('m2', [mkFile('f2', paper('b'))]),
    ] as UIChatMessage[];
    const threshold = thresholdFor(1);

    const plan = planAttachmentPreviews({ messages, threshold });

    expect([...plan.previewFileIds].sort()).toEqual(['f1', 'f2']);
    expect(plan.accounting.adjustedTotal).toBeGreaterThan(threshold);
  });
});
