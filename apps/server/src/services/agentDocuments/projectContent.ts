import { DOCUMENT_FOLDER_TYPE } from '@lobechat/database/schemas';

import type { AgentDocument } from '@/database/models/agentDocuments';

import { isManagedSkillDocument } from '../agentDocumentVfs/mounts/skills/providers/providerSkillsAgentDocumentUtils';
import { isEmptyParseShellDocument, projectEmptyParseShell } from './emptyParseShell';
import { exportEditorDataSnapshot } from './headlessEditor';

type ProjectableAgentDocument = Pick<
  AgentDocument,
  'content' | 'editorData' | 'fileType' | 'templateId'
>;

/** The document with its text as Markdown, converted from what the editor saved. */
export async function projectDocumentContent<T extends ProjectableAgentDocument>(
  doc: T,
): Promise<T>;
export async function projectDocumentContent<T extends ProjectableAgentDocument>(
  doc: T | undefined,
): Promise<T | undefined>;
export async function projectDocumentContent<T extends ProjectableAgentDocument>(
  doc: T | undefined,
): Promise<T | undefined> {
  if (!doc?.editorData) return doc;
  if (doc.fileType === DOCUMENT_FOLDER_TYPE) return doc;
  if (isManagedSkillDocument(doc)) return doc;
  // An empty-parse shell hydrates to an empty Lexical state, which throws
  // Lexical error #38 on every editorData load. Project it as the empty
  // document it is instead of re-entering the editor.
  if (isEmptyParseShellDocument(doc)) return projectEmptyParseShell(doc);

  try {
    const snapshot = await exportEditorDataSnapshot({
      editorData: doc.editorData,
      fallbackContent: doc.content,
    });

    const content =
      snapshot.content.trim().length === 0 && doc.content.trim().length > 0
        ? doc.content
        : snapshot.content;

    return { ...doc, content };
  } catch (error) {
    console.error('[AgentDocumentsService] Failed to project editorData to Markdown:', error);
    return doc;
  }
}
