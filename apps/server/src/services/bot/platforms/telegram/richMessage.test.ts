import { describe, expect, it } from 'vitest';

import {
  extractTelegramRichMessageMedia,
  extractTelegramRichMessageText,
  extractTelegramRichText,
} from './richMessage';

describe('extractTelegramRichText', () => {
  it('flattens strings, arrays, formatting spans, urls, custom emojis, and math', () => {
    expect(
      extractTelegramRichText([
        'Reply rate ',
        { text: '42%', type: 'bold' },
        ' ',
        { alternative_text: '📉', custom_emoji_id: '1', type: 'custom_emoji' },
        ' — ',
        { text: 'Dashboard', type: 'url', url: 'https://example.com/dash' },
        ' ',
        { expression: 'x / y', type: 'mathematical_expression' },
        { name: 'sec-1', type: 'anchor' },
      ]),
    ).toBe('Reply rate 42% 📉 — Dashboard x / y');
  });

  it('falls back to url when url rich text has empty label', () => {
    expect(
      extractTelegramRichText({ text: '', type: 'url', url: 'https://example.com/report' }),
    ).toBe('https://example.com/report');
  });
});

describe('extractTelegramRichMessageText', () => {
  it('returns undefined for missing or empty rich_message', () => {
    expect(extractTelegramRichMessageText(undefined)).toBeUndefined();
    expect(extractTelegramRichMessageText({ blocks: [] })).toBeUndefined();
    expect(extractTelegramRichMessageText({ blocks: [{ type: 'divider' }] })).toBeUndefined();
  });

  it('extracts headings, paragraphs, tables, lists, details, blockquotes, and captions', () => {
    const richMessage = {
      blocks: [
        { size: 2, text: 'Daily Ops Report', type: 'heading' },
        {
          text: ['Reply success rate dropped to ', { text: '61.2%', type: 'bold' }],
          type: 'paragraph',
        },
        {
          caption: 'Breakdown',
          cells: [
            [
              { align: 'left', is_header: true, text: 'Metric', valign: 'top' },
              { align: 'right', is_header: true, text: 'Value', valign: 'top' },
            ],
            [
              { align: 'left', text: 'Success rate', valign: 'top' },
              { align: 'right', text: '61.2%', valign: 'top' },
            ],
          ],
          type: 'table',
        },
        {
          items: [
            {
              blocks: [{ text: 'Check upstream timeout', type: 'paragraph' }],
              has_checkbox: true,
              is_checked: true,
              label: '',
            },
            {
              blocks: [{ text: 'Verify quota', type: 'paragraph' }],
              has_checkbox: true,
              label: '',
            },
          ],
          type: 'list',
        },
        {
          blocks: [{ text: 'Detailed trace output', type: 'pre' }],
          summary: 'Details',
          type: 'details',
        },
        {
          caption: { credit: 'Grafana', text: 'Latency spike chart' },
          photo: [{ file_id: 'p1' }],
          type: 'photo',
        },
      ],
    };

    expect(extractTelegramRichMessageText(richMessage)).toBe(
      [
        'Daily Ops Report',
        'Reply success rate dropped to 61.2%',
        'Breakdown\nMetric | Value\nSuccess rate | 61.2%',
        '- [x] Check upstream timeout\n- [ ] Verify quota',
        'Details\nDetailed trace output',
        'Latency spike chart (Grafana)',
      ].join('\n\n'),
    );
  });

  it('extracts text from unknown future block types carrying text or blocks', () => {
    expect(
      extractTelegramRichMessageText({
        blocks: [{ text: 'Future block summary', type: 'callout' }],
      }),
    ).toBe('Future block summary');
  });
});

describe('extractTelegramRichMessageMedia', () => {
  it('collects photos, videos, audio, documents, and animations including nested blocks', () => {
    const richMessage = {
      blocks: [
        {
          photo: [
            { file_id: 'small', file_size: 100 },
            { file_id: 'large', file_size: 5000 },
          ],
          type: 'photo',
        },
        {
          blocks: [
            {
              document: {
                file_id: 'doc-1',
                file_name: 'report.pdf',
                file_size: 2048,
                mime_type: 'application/pdf',
              },
              type: 'document',
            },
            {
              photo: [{ file_id: 'large', file_size: 5000 }],
              type: 'photo',
            },
          ],
          summary: 'Attachments',
          type: 'details',
        },
        {
          blocks: [
            {
              video: {
                file_id: 'vid-1',
                file_name: 'demo.mp4',
                file_size: 8000,
                mime_type: 'video/mp4',
              },
              type: 'video',
            },
            {
              voice_note: {
                file_id: 'voice-1',
                file_size: 512,
                mime_type: 'audio/ogg',
              },
              type: 'voice_note',
            },
          ],
          type: 'collage',
        },
      ],
    };

    expect(extractTelegramRichMessageMedia(richMessage)).toEqual([
      { fileId: 'large', size: 5000, type: 'image' },
      {
        fileId: 'doc-1',
        mimeType: 'application/pdf',
        name: 'report.pdf',
        size: 2048,
        type: 'file',
      },
      {
        fileId: 'vid-1',
        mimeType: 'video/mp4',
        name: 'demo.mp4',
        size: 8000,
        type: 'video',
      },
      {
        fileId: 'voice-1',
        mimeType: 'audio/ogg',
        size: 512,
        type: 'audio',
      },
    ]);
  });
});
