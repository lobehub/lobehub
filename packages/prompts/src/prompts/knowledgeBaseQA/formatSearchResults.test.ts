import { describe, expect, it } from 'vitest';

import type { DocumentSearchResult, FileSearchResult } from './formatSearchResults';
import { formatSearchResults } from './formatSearchResults';

describe('formatSearchResults', () => {
  it('limits visual claims to one sampled frame and preserves the citation', () => {
    const text = '[00:01:04–00:01:05] Visual: Two blue boxes.';
    const file = {
      fileId: 'video',
      fileName: 'clip.ts',
      path: 'slides & demos/clip.ts',
      relevanceScore: 1,
      topChunks: [{ similarity: 1, text }],
    };
    const result = formatSearchResults(
      [file],
      'What color are the boxes?',
      [],
      undefined,
      'readDocument',
    );
    expect(result).toContain('path="slides &amp; demos/clip.ts"');
    expect(result).toContain('Use the readDocument tool');
    expect(result).toContain('one sampled frame');
    expect(result).toContain('Never combine different screens under one citation');
    expect(result).toContain('exact time range');
    expect(result).toContain(text);
    expect(formatSearchResults([{ ...file, fileName: 'notes.txt' }], 'boxes')).not.toContain(
      'one sampled frame',
    );
  });

  it('uses the slide for extension lookups and keeps speech for other questions', () => {
    const text =
      '[00:03:15–00:03:41] Misheard spelling\nOCR: [Row] Audio | .wav · [Row] Text | .txt · Supported types';
    const file = {
      fileId: 'video',
      fileName: 'clip.ts',
      relevanceScore: 1,
      topChunks: [{ similarity: 1, text }],
    };
    for (const query of [
      'Audio',
      'Audio file extensions',
      'Audio 文件后缀有哪些',
      'Audio 列了哪些格式',
      'Is .wav an office format?',
      'Is .wav in the Text category?',
    ]) {
      const result = formatSearchResults([file], query);
      expect(result).toContain('[00:03:15–00:03:41]');
      expect(result).toContain('[Row] Audio | .wav\n[Row] Text | .txt');
      expect(result).not.toContain('Misheard spelling');
    }
    expect(formatSearchResults([file], 'Why is audio supported?')).toContain('Misheard spelling');
    expect(formatSearchResults([file], 'Image extensions')).toContain('Misheard spelling');
    expect(file.topChunks[0].text).toBe(text);
  });

  it('matches a slide category even when a question separates digits and letters', () => {
    const file = {
      fileId: 'video',
      fileName: 'demo.ts',
      relevanceScore: 1,
      topChunks: [
        {
          text: '[00:01:00–00:01:30] STag\nOCR: [Row] 3D模型类 | .stl, .obj, .step',
          similarity: 1,
        },
      ],
    };
    const prompt = formatSearchResults([file], '课件中 3D 模型类列了哪些格式？');
    expect(prompt).toContain('.stl, .obj, .step');
    expect(prompt).not.toContain('STag');
  });

  it('keeps video table rows separate and directs the model to cite the exact source', () => {
    const rows = '[Row] Music | .wav, .mp3 · [Row] Sheets | .ods';
    const text = '[00:03:15–00:03:41] Unpunctuated speech\nOCR: ' + rows;
    const hit = {
      fileId: 'video',
      fileName: 'clip.ts',
      relevanceScore: 1,
      topChunks: [{ similarity: 1, text }],
    };
    const result = formatSearchResults([hit], 'what is on the slide?');
    expect(result).toContain('[Row] Music | .wav, .mp3\n[Row] Sheets | .ods');
    expect(result).toContain('same row');
    expect(result).toContain('exact time range');
    expect(formatSearchResults([{ ...hit, fileName: 'note.txt' }], 'news')).not.toContain(
      'same row',
    );
  });

  it('should format single file with multiple chunks', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'file-123',
        fileName: 'Getting Started Guide.md',
        relevanceScore: 0.92,
        topChunks: [
          {
            similarity: 0.95,
            text: 'To get started with the application, first install all dependencies using npm install or yarn install. Make sure you have Node.js version 16 or higher installed on your system.',
          },
          {
            similarity: 0.88,
            text: 'After installation, you can run the development server with npm run dev. The application will be available at http://localhost:3000 by default.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'how to install the application');
    expect(result).toMatchSnapshot();
  });

  it('should format multiple files with varying relevance scores', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'doc-001',
        fileName: 'API Reference.md',
        relevanceScore: 0.95,
        topChunks: [
          {
            similarity: 0.98,
            text: 'The Authentication API provides endpoints for user login, logout, and token refresh. All endpoints require HTTPS and proper API keys.',
          },
          {
            similarity: 0.92,
            text: 'To authenticate a user, send a POST request to /api/auth/login with username and password in the request body.',
          },
        ],
      },
      {
        fileId: 'doc-002',
        fileName: 'Security Best Practices.md',
        relevanceScore: 0.87,
        topChunks: [
          {
            similarity: 0.89,
            text: 'Always use environment variables to store sensitive information like API keys and database credentials. Never commit these to version control.',
          },
          {
            similarity: 0.85,
            text: 'Implement rate limiting on all public endpoints to prevent abuse and DDoS attacks.',
          },
        ],
      },
      {
        fileId: 'doc-003',
        fileName: 'Troubleshooting Guide.md',
        relevanceScore: 0.73,
        topChunks: [
          {
            similarity: 0.75,
            text: 'If you encounter authentication errors, first verify that your API key is valid and has not expired.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'API authentication security');
    expect(result).toMatchSnapshot();
  });

  it('should format long text chunks without truncation', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'long-doc',
        fileName: 'Detailed Documentation.md',
        relevanceScore: 0.91,
        topChunks: [
          {
            similarity: 0.93,
            text: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'documentation details');
    expect(result).toMatchSnapshot();
  });

  it('should handle empty file results', () => {
    const fileResults: FileSearchResult[] = [];
    const result = formatSearchResults(fileResults, 'no results query');
    expect(result).toMatchSnapshot();
  });

  it('should format file with special characters in name', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'special-123',
        fileName: 'FAQ: Common Questions & Answers (2024).md',
        relevanceScore: 0.88,
        topChunks: [
          {
            similarity: 0.9,
            text: 'Q: How do I reset my password? A: Click on the "Forgot Password" link on the login page.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'password reset');
    expect(result).toMatchSnapshot();
  });

  it('should handle files with low relevance scores', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'low-relevance',
        fileName: 'Tangentially Related.md',
        relevanceScore: 0.32,
        topChunks: [
          {
            similarity: 0.35,
            text: 'This document contains some loosely related information that might be helpful.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'specific technical query');
    expect(result).toMatchSnapshot();
  });

  it('should format query with special characters', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'code-sample',
        fileName: 'Code Examples.md',
        relevanceScore: 0.94,
        topChunks: [
          {
            similarity: 0.96,
            text: 'Use the following TypeScript code: const result = await fetchData<T>({ url, params });',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'How to use fetchData<T> with async/await?');
    expect(result).toMatchSnapshot();
  });

  it('should handle file with multiple high-similarity chunks', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'comprehensive-guide',
        fileName: 'Complete Tutorial.md',
        relevanceScore: 0.96,
        topChunks: [
          {
            similarity: 0.98,
            text: 'Step 1: Initialize the project with the configuration file.',
          },
          {
            similarity: 0.97,
            text: 'Step 2: Configure the environment variables for your deployment.',
          },
          {
            similarity: 0.96,
            text: 'Step 3: Run the migration scripts to set up the database schema.',
          },
          {
            similarity: 0.95,
            text: 'Step 4: Start the development server and verify everything is working.',
          },
        ],
      },
    ];

    const result = formatSearchResults(fileResults, 'project setup steps');
    expect(result).toMatchSnapshot();
  });

  it('should format documents only (BM25 hits, no file chunks)', () => {
    const documents: DocumentSearchResult[] = [
      {
        documentId: 'docs_abc123',
        knowledgeBaseId: 'kb_main',
        relevance: 1.2,
        snippet: 'machine learning is a subset of artificial intelligence...',
        title: 'ML Notes',
      },
    ];
    const result = formatSearchResults([], 'machine learning', documents);
    expect(result).toMatchSnapshot();
  });

  it('should format mixed file chunks and documents', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'file_pdf1',
        fileName: 'AI Handbook.pdf',
        relevanceScore: 0.91,
        topChunks: [{ similarity: 0.94, text: 'Neural networks are computational models...' }],
      },
    ];
    const documents: DocumentSearchResult[] = [
      {
        documentId: 'docs_inline1',
        knowledgeBaseId: 'kb_research',
        relevance: 1.5,
        snippet: 'Deep learning architectures include CNNs, RNNs, and Transformers.',
        title: 'Deep Learning Cheatsheet',
      },
    ];
    const result = formatSearchResults(fileResults, 'neural networks', documents);
    expect(result).toMatchSnapshot();
  });

  it('should expose fileId attribute on file-backed documents', () => {
    const documents: DocumentSearchResult[] = [
      {
        documentId: 'docs_pdf_xyz',
        fileId: 'file_pdf_xyz',
        knowledgeBaseId: 'kb_research',
        relevance: 1.4,
        snippet: 'Attention is all you need...',
        title: 'Attention Paper',
      },
    ];
    const result = formatSearchResults([], 'attention', documents);
    expect(result).toContain('fileId="file_pdf_xyz"');
    expect(result).toContain('id="docs_pdf_xyz"');
  });

  it('reports partial retrieval without excluding successful keyword matches', () => {
    const file = {
      fileId: 'file_1',
      fileName: 'test.ts',
      relevanceScore: 1,
      topChunks: [{ similarity: 1, text: 'match' }],
    };
    const partial = formatSearchResults([file], 'match', [], { vector: 'offline' });
    expect(partial).not.toContain('only document results');
    expect(formatSearchResults([file], 'match', [], { keyword: 'offline' })).toContain(
      'keyword search unavailable',
    );
  });

  it('should annotate when vector search fails but BM25 succeeds', () => {
    const documents: DocumentSearchResult[] = [
      {
        documentId: 'docs_only',
        knowledgeBaseId: 'kb_main',
        relevance: 1.1,
        snippet: 'fallback content via BM25',
        title: 'Fallback Note',
      },
    ];
    const result = formatSearchResults([], 'test query', documents, {
      vector: 'Invalid API key for embedding provider',
    });
    expect(result).toMatchSnapshot();
  });

  it('should annotate when BM25 fails but vector succeeds', () => {
    const fileResults: FileSearchResult[] = [
      {
        fileId: 'file_only',
        fileName: 'Sole Result.pdf',
        relevanceScore: 0.8,
        topChunks: [{ similarity: 0.82, text: 'partial info' }],
      },
    ];
    const result = formatSearchResults(fileResults, 'test query', [], {
      bm25: 'paradedb extension unavailable',
    });
    expect(result).toMatchSnapshot();
  });

  it('should annotate empty result with both errors', () => {
    const result = formatSearchResults([], 'test query', [], {
      bm25: 'paradedb extension unavailable',
      vector: 'Invalid API key for embedding provider',
    });
    expect(result).toMatchSnapshot();
  });

  it('tells results with the same name apart by path', () => {
    const result = formatSearchResults(
      [
        {
          fileId: 'file-1',
          fileName: 'rest.md',
          path: 'binance/rest.md',
          relevanceScore: 0.9,
          topChunks: [],
        },
      ],
      'limits',
      [
        {
          documentId: 'docs-1',
          knowledgeBaseId: 'kb',
          path: 'okx/rest.md',
          relevance: 1,
          snippet: 's',
          title: 'rest.md',
        },
      ],
    );

    expect(result).toContain('name="rest.md" path="binance/rest.md" relevanceScore=');
    expect(result).toContain('title="rest.md" path="okx/rest.md" relevance=');
  });
});
