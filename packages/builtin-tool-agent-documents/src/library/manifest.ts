import { KnowledgeBaseManifest } from '@lobechat/builtin-tool-knowledge-base';
import type { BuiltinToolManifest, LobeChatPluginApi } from '@lobechat/types';

import { AgentDocumentsManifest } from '../manifest';
import { AgentDocumentsApiName, AgentDocumentsIdentifier } from '../types';
import { librarySystemPrompt } from './systemRole';
import { LibraryKnowledgeApiName } from './types';

interface ApiOverride {
  description?: string;
  properties?: Record<string, unknown>;
}

const ANY_LIBRARY_ID_DESCRIPTION =
  'Document ID: the "id" or "documentId" from listDocuments, a docs_* ID from searchKnowledgeBase, or an ID from the document index.';

const KNOWLEDGE_BASE_ID_DESCRIPTION =
  'Knowledge base ID from listKnowledgeBases. Omit for your own library.';

const extendApi = (api: LobeChatPluginApi, override?: ApiOverride): LobeChatPluginApi => {
  if (!override) return api;

  return {
    ...api,
    description: override.description ?? api.description,
    parameters: {
      ...api.parameters,
      properties: { ...api.parameters.properties, ...override.properties },
    } as LobeChatPluginApi['parameters'],
  };
};

const documentOverrides: Record<string, ApiOverride> = {
  [AgentDocumentsApiName.createDocument]: {
    description:
      'Create a document in your own library, or in another knowledge base when knowledgeBaseId is given.',
    properties: {
      knowledgeBaseId: {
        description: `${KNOWLEDGE_BASE_ID_DESCRIPTION} hintIsSkill and scope only apply to your own library.`,
        type: 'string',
      },
    },
  },
  [AgentDocumentsApiName.listDocuments]: {
    description:
      'List the documents in your own library, or everything in another knowledge base when knowledgeBaseId is given. Use it to find a document by title, expand a folder collapsed in the document index, or see crawled web pages (sourceType="web"). Entries of your own library report type (file or folder), parentId (null at the root), childCount and updatedAt; entries of another knowledge base show their path. Pass parentId to list one folder. Uploads that are in no knowledge base are listed by listFiles.',
    properties: {
      knowledgeBaseId: {
        description: `${KNOWLEDGE_BASE_ID_DESCRIPTION} scope and sourceType only apply to your own library.`,
        type: 'string',
      },
    },
  },
  [AgentDocumentsApiName.moveDocuments]: {
    description:
      'Move documents or folders under another folder or document of the same library, or to the root of your own library. Titles, IDs, content, history and load rules are kept. Each ID is reported as moved, unchanged or failed; one failure does not stop the rest. In another knowledge base, documents and folders can only move into its folders, and uploaded files cannot be moved.',
  },
  [AgentDocumentsApiName.readDocument]: {
    description:
      'Read one document or uploaded file from any library. Documents of your own library default to XML, whose node IDs modifyNodes needs; everything else is returned as text. Long content comes one window at a time and ends with the offset to continue from.',
    properties: {
      id: {
        description: `${ANY_LIBRARY_ID_DESCRIPTION} Also accepts the file_* ID of an uploaded file.`,
        type: 'string',
      },
    },
  },
  [AgentDocumentsApiName.renameDocument]: {
    properties: { id: { description: ANY_LIBRARY_ID_DESCRIPTION, type: 'string' } },
  },
  [AgentDocumentsApiName.replaceDocumentContent]: {
    description:
      'Replace the entire content of a document in any library. In your own library prefer modifyNodes for targeted edits; in another knowledge base this is the only way to edit, so read the document first and send the complete revised text.',
    properties: { id: { description: ANY_LIBRARY_ID_DESCRIPTION, type: 'string' } },
  },
};

const knowledgeOverrides: Record<string, ApiOverride> = {
  [LibraryKnowledgeApiName.addFiles]: {
    description: 'Add existing uploads or documents to a knowledge base by their IDs.',
  },
  [LibraryKnowledgeApiName.getFileDetail]: {
    description: 'Get the metadata and URL of an uploaded file by its file_* ID.',
  },
  [LibraryKnowledgeApiName.listFiles]: {
    description:
      "List the user's uploads that are in no knowledge base yet, by category or name. This is where most uploaded files (images, PDFs, documents) are.",
  },
  [LibraryKnowledgeApiName.listKnowledgeBases]: {
    description:
      'List the knowledge bases the user can open. Your own library is not listed: every document API uses it when no knowledgeBaseId is given.',
  },
  [LibraryKnowledgeApiName.searchKnowledgeBase]: {
    description:
      'Search the content of your own library and of the knowledge bases enabled for this agent. Uploaded files match by meaning, documents by their words. Returns excerpts; read the full text with readDocument. A knowledge base you just created is not searchable until it is attached to this agent.',
  },
};

const pickApis = (
  manifest: BuiltinToolManifest,
  names: readonly string[],
  overrides: Record<string, ApiOverride>,
) =>
  names.map((name) => {
    const api = manifest.api.find((item) => item.name === name);
    if (!api) throw new Error(`${manifest.identifier} has no API named ${name}`);
    return extendApi(api, overrides[name]);
  });

/**
 * The knowledge-base tool and the documents tool as one: your own library by default, any other
 * knowledge base by ID. It keeps the documents tool's identifier, so tool cards, registered
 * outputs, archived results and earlier conversations work unchanged.
 */
export const LibraryManifest: BuiltinToolManifest = {
  ...AgentDocumentsManifest,
  api: [
    ...pickApis(
      KnowledgeBaseManifest,
      [
        LibraryKnowledgeApiName.searchKnowledgeBase,
        LibraryKnowledgeApiName.listKnowledgeBases,
        LibraryKnowledgeApiName.listFiles,
        LibraryKnowledgeApiName.getFileDetail,
      ],
      knowledgeOverrides,
    ),
    ...pickApis(AgentDocumentsManifest, Object.values(AgentDocumentsApiName), documentOverrides),
    ...pickApis(
      KnowledgeBaseManifest,
      [
        LibraryKnowledgeApiName.createKnowledgeBase,
        LibraryKnowledgeApiName.deleteKnowledgeBase,
        LibraryKnowledgeApiName.addFiles,
        LibraryKnowledgeApiName.removeFiles,
      ],
      knowledgeOverrides,
    ),
  ],
  identifier: AgentDocumentsIdentifier,
  meta: {
    avatar: '📚',
    description:
      "Search, read, write and organize documents in this agent's own library and the user's knowledge bases, and find the user's uploaded files",
    title: 'Knowledge Base',
  },
  systemRole: librarySystemPrompt,
};
