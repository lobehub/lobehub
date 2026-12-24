import type { BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { KnowledgeBaseApiName, KnowledgeBaseIdentifier } from './types';

export const KnowledgeBaseManifest: BuiltinToolManifest = {
  api: [
    // ---- Resource Library Files (highest priority — most user files live here) ----
    {
      description:
        "List files from the user's resource library. This is where most user-uploaded files live (images, PDFs, documents, etc.). Files already added to a knowledge base are NOT listed here — use viewKnowledgeBase for those. Supports filtering by category and search query. **Use this first when looking for a file in the user's library.**",
      name: KnowledgeBaseApiName.listFiles,
      parameters: {
        properties: {
          category: {
            description:
              'Filter by file category. Options: "images", "documents", "audios", "videos", "websites". Omit to list all categories.',
            enum: ['images', 'documents', 'audios', 'videos', 'websites'],
            type: 'string',
          },
          limit: {
            default: 50,
            description: 'Number of files to return per page (default: 50).',
            maximum: 100,
            minimum: 1,
            type: 'number',
          },
          offset: {
            default: 0,
            description: 'Offset for pagination (default: 0).',
            minimum: 0,
            type: 'number',
          },
          q: {
            description: 'Search query to filter files by name.',
            type: 'string',
          },
        },
        required: [],
        type: 'object',
      },
    },
    {
      description:
        'Get detailed metadata of a specific file by ID, including name, type, size, URL, and timestamps. Works for any file in the system regardless of knowledge base association.',
      name: KnowledgeBaseApiName.getFileDetail,
      parameters: {
        properties: {
          id: {
            description: 'The file ID to get details for.',
            type: 'string',
          },
        },
        required: ['id'],
        type: 'object',
      },
    },
    // ---- Knowledge Base Visibility ----
    {
      description:
        'List all knowledge bases available to the current user. Returns name, description, and metadata for each knowledge base. Use this when the user asks about knowledge bases, or to find a library file that listFiles did not return.',
      name: KnowledgeBaseApiName.listKnowledgeBases,
      parameters: {
        properties: {},
        required: [],
        type: 'object',
      },
    },
    {
      description:
        'View a specific knowledge base and list its files, documents and folders with pagination. Items inside a folder are listed by path (e.g. "okx/rest.md"). Pass parentId to browse one folder instead of every level.',
      name: KnowledgeBaseApiName.viewKnowledgeBase,
      parameters: {
        properties: {
          id: {
            description: 'The ID of the knowledge base to view.',
            type: 'string',
          },
          limit: {
            default: 50,
            description: 'Number of items to return per page (default: 50, max: 100).',
            maximum: 100,
            minimum: 1,
            type: 'number',
          },
          offset: {
            default: 0,
            description: 'Offset for pagination (default: 0).',
            minimum: 0,
            type: 'number',
          },
          parentId: {
            description:
              'List only the direct children of this folder: the ID of a custom/folder item from a previous listing of the same knowledge base. Omit to list items at every level.',
            type: 'string',
          },
        },
        required: ['id'],
        type: 'object',
      },
    },
    // ---- Search & Read ----
    {
      description:
        'Search the knowledge base. Returns two result types: (1) <files> — uploaded files matched by semantic vector search at chunk-level (file_* IDs); (2) <documents> — inline notes/documents matched by full-text BM25 search at document-level (docs_* IDs). Only covers knowledge bases attached to and enabled for this agent (plus, in task runs, knowledge bases enabled on the task project) — a knowledge base or document you just created is not searchable until it is attached and enabled; if readKnowledge or viewKnowledgeBase is among your available tools, read or browse those directly instead, otherwise tell the user. Use this to discover relevant content first, then call readKnowledge with the returned IDs to get full content. Resolve pronouns/references to concrete entities for best vector recall.',
      name: KnowledgeBaseApiName.searchKnowledgeBase,
      parameters: {
        properties: {
          query: {
            description:
              'The search query to find relevant information. Be specific and use concrete entities. IMPORTANT: Resolve all pronouns and references (like "it", "that", "this") to actual entity names before searching, as this uses semantic vector search which works best with concrete terms.',
            type: 'string',
          },
          topK: {
            default: 15,
            description:
              'Number of top relevant chunks to return (default: 15). Each file will include the most relevant chunks.',
            maximum: 100,
            minimum: 5,
            type: 'number',
          },
        },
        required: ['query'],
        type: 'object',
      },
    },
    {
      description:
        'Read the content of specific resources from the knowledge base, one bounded window per file. Accepts both file IDs (file_*) for uploaded files and document IDs (docs_*) for inline documents created via createDocument. Use this after searchKnowledgeBase or viewKnowledgeBase. Each call returns at most `limit` lines (default 400) and about 10,000 characters per file; when the result says truncated="true", call again with the suggested offset to continue. Prefer searchKnowledgeBase to locate the relevant part first, and do not re-read a file you have already read in this conversation.',
      name: KnowledgeBaseApiName.readKnowledge,
      parameters: {
        properties: {
          fileIds: {
            description:
              'Array of resource IDs to read. Accepts file IDs (file_*) and document IDs (docs_*) returned by searchKnowledgeBase or viewKnowledgeBase.',
            items: {
              type: 'string',
            },
            type: 'array',
          },
          limit: {
            description:
              'Maximum number of lines to return per file (default 400, max 2000). Applies to every file in fileIds. Output is additionally capped at about 10,000 characters per file.',
            maximum: 2000,
            minimum: 1,
            type: 'number',
          },
          offset: {
            description:
              '1-based line number to start reading from (default 1). Applies to every file in fileIds, so page one file per call when their suggested offsets differ. Use the offset suggested in a previous truncated result to read the next window.',
            minimum: 1,
            type: 'number',
          },
        },
        required: ['fileIds'],
        type: 'object',
      },
    },
    // ---- P1: Management ----
    {
      description:
        'Create a new knowledge base. Returns the ID of the newly created knowledge base.',
      name: KnowledgeBaseApiName.createKnowledgeBase,
      parameters: {
        properties: {
          description: {
            description: 'Optional description of the knowledge base.',
            type: 'string',
          },
          name: {
            description: 'Name of the knowledge base to create.',
            type: 'string',
          },
        },
        required: ['name'],
        type: 'object',
      },
    },
    {
      description:
        'Permanently delete a knowledge base by ID, together with the files that belong only to it. Files that are also in other knowledge bases are kept. This cannot be undone. The user is always asked to confirm first, even in auto-run mode, so tell the user what you are deleting and why.',
      humanIntervention: 'always',
      name: KnowledgeBaseApiName.deleteKnowledgeBase,
      parameters: {
        properties: {
          id: {
            description: 'The ID of the knowledge base to delete.',
            type: 'string',
          },
        },
        required: ['id'],
        type: 'object',
      },
    },
    {
      description:
        'Create a new text/markdown document directly inside a knowledge base. This is useful for adding notes, summaries, or any text content without uploading a file.',
      name: KnowledgeBaseApiName.createDocument,
      parameters: {
        properties: {
          content: {
            description: 'The text or markdown content of the document.',
            type: 'string',
          },
          knowledgeBaseId: {
            description: 'The ID of the knowledge base to create the document in.',
            type: 'string',
          },
          parentId: {
            description: 'Optional parent folder ID. Omit to place at root level.',
            type: 'string',
          },
          title: {
            description: 'Title of the document.',
            type: 'string',
          },
        },
        required: ['knowledgeBaseId', 'title', 'content'],
        type: 'object',
      },
    },
    {
      description:
        'Edit an existing text/markdown document in a knowledge base in place: replace its content, rename it, or move it under another folder. The document keeps its ID, so existing references stay valid — use this instead of creating a new document to revise one; createDocument only creates new documents. Get the documentId from documents[].documentId in searchKnowledgeBase results or from the item list of viewKnowledgeBase. Provide at least one of title, content or parentId; omitted fields are left unchanged, so to only rename or move a document, do not send content. Only documents created as notes (custom/document) can be edited; uploaded files such as parsed PDFs cannot.',
      name: KnowledgeBaseApiName.updateDocument,
      parameters: {
        properties: {
          content: {
            description:
              'New full text or markdown content. It replaces the whole current body, so read the document first with readKnowledge and send the complete revised text. Omit to keep the current content.',
            type: 'string',
          },
          documentId: {
            description: 'The ID of the document to edit (docs_*).',
            type: 'string',
          },
          parentId: {
            description:
              'Optional ID of a folder in the same knowledge base to move this document under. Omit to keep its current location.',
            type: 'string',
          },
          title: {
            description: 'New title of the document. Omit to keep the current title.',
            type: 'string',
          },
        },
        required: ['documentId'],
        type: 'object',
      },
    },
    {
      description:
        'Add existing files to a knowledge base by their file IDs. The files must already exist in the system.',
      name: KnowledgeBaseApiName.addFiles,
      parameters: {
        properties: {
          fileIds: {
            description: 'Array of file IDs to add to the knowledge base.',
            items: { type: 'string' },
            type: 'array',
          },
          knowledgeBaseId: {
            description: 'The ID of the knowledge base to add files to.',
            type: 'string',
          },
        },
        required: ['knowledgeBaseId', 'fileIds'],
        type: 'object',
      },
    },
    {
      description:
        'Remove files from a knowledge base by their file IDs. This only removes the association; the files themselves are not deleted.',
      name: KnowledgeBaseApiName.removeFiles,
      parameters: {
        properties: {
          fileIds: {
            description: 'Array of file IDs to remove from the knowledge base.',
            items: { type: 'string' },
            type: 'array',
          },
          knowledgeBaseId: {
            description: 'The ID of the knowledge base to remove files from.',
            type: 'string',
          },
        },
        required: ['knowledgeBaseId', 'fileIds'],
        type: 'object',
      },
    },
  ],
  identifier: KnowledgeBaseIdentifier,
  meta: {
    avatar: '📚',
    description:
      "Find, browse, and read the user's uploaded files (resource library), and search organized knowledge bases via semantic vector search — the tool for any request about the user's own files or uploads",
    title: 'Knowledge Base',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
