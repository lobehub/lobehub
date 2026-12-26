// @vitest-environment node
import { isCountedAuthoredDocument, USER_MEMORY_PERSONA_FILE_TYPE } from '@lobechat/const';
import { type LobeChatDatabase } from '@lobechat/database';
import {
  documentHistories,
  documents,
  userPersonaDocumentHistories,
  userPersonaDocuments,
  users,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { DocumentModel } from '@/database/models/document';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { isValidEditorData } from '@/libs/editor/isValidEditorData';
import { DocumentService } from '@/server/services/document';

import { buildPersonaEditorData, PersonaDocumentService } from '../document';

let db: LobeChatDatabase;
const userId = 'user-persona-doc-sync';

beforeEach(async () => {
  db = await getTestDB();
  await db.delete(documentHistories);
  await db.delete(userPersonaDocumentHistories);
  await db.delete(userPersonaDocuments);
  await db.delete(documents);
  await db.delete(users);
  await db.insert(users).values({ id: userId });
});

describe('PersonaDocumentService', () => {
  it('backs a new persona with a canonical private document excluded from Pages and quotas', async () => {
    const service = new PersonaDocumentService(db, userId);

    const saved = await service.savePersona({
      editedBy: 'agent',
      operationId: 'wfr_v1',
      persona: '## Identity\n\nBuilds developer tools.',
      saveSource: 'llm_call',
      tagline: 'Toolmaker',
    });

    expect(saved.document.version).toBe(1);
    expect(saved.document.documentId).toBe(saved.backingDocumentId);
    expect(saved.historyId).toBeUndefined();

    const [docRow] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, saved.backingDocumentId));
    expect(docRow).toBeDefined();
    expect(docRow?.fileType).toBe(USER_MEMORY_PERSONA_FILE_TYPE);
    expect(docRow?.sourceType).toBe('agent');
    expect(docRow?.visibility).toBe('private');
    expect(docRow?.workspaceId).toBeNull();
    expect(docRow?.content).toBe('## Identity\n\nBuilds developer tools.');
    expect(isValidEditorData(docRow?.editorData)).toBe(true);
    expect(isCountedAuthoredDocument(docRow!)).toBe(false);

    // Must never leak into standard Pages listings.
    const listedPages = await new DocumentModel(db, userId).query({});
    expect(listedPages.items.map((item) => item.id)).not.toContain(saved.backingDocumentId);

    // Versions live in document_histories, not duplicated into the legacy history table.
    const legacyRows = await db
      .select()
      .from(userPersonaDocumentHistories)
      .where(eq(userPersonaDocumentHistories.userId, userId));
    expect(legacyRows).toHaveLength(0);
  });

  it('records the pre-update snapshot in document_histories on updates and restores cleanly', async () => {
    const service = new PersonaDocumentService(db, userId);

    const v1 = await service.savePersona({
      operationId: 'wfr_1',
      persona: '## Identity\n\nVersion one details.',
      saveSource: 'llm_call',
      tagline: 'V1',
    });

    const v2 = await service.savePersona({
      operationId: 'wfr_2',
      persona: '## Identity\n\nVersion two details.',
      saveSource: 'llm_call',
      tagline: 'V2',
    });

    expect(v2.backingDocumentId).toBe(v1.backingDocumentId);
    expect(v2.document.version).toBe(2);
    expect(v2.historyId).toBeDefined();

    const versions = await service.listVersions();
    expect(versions).toHaveLength(1);
    expect(versions[0].id).toBe(v2.historyId);
    expect(versions[0].saveSource).toBe('llm_call');
    expect(versions[0].snapshotPersona).toContain('Version one details.');

    const restored = await service.restoreVersion(v2.historyId!);
    expect(restored.document.version).toBe(3);
    expect(restored.document.persona).toContain('Version one details.');

    const attribution = await service.getEditAttribution(restored.document);
    expect(attribution.lastEditedByUser).toBe(true);
  });

  it('preserves a legacy persona baseline in document_histories on first document-backed update', async () => {
    const personaModel = new UserPersonaModel(db, userId);
    const { document: legacy } = await personaModel.upsertPersona({
      persona: 'Legacy persona without backing document.',
      tagline: 'Legacy tagline',
    });
    expect(legacy.documentId).toBeNull();

    const service = new PersonaDocumentService(db, userId);
    const updated = await service.savePersona({
      operationId: 'wfr_upgrade',
      persona: 'Updated persona after automatic weekly refresh.',
      saveSource: 'llm_call',
      tagline: 'Updated tagline',
    });

    expect(updated.document.version).toBe(2);
    expect(updated.document.documentId).toBe(updated.backingDocumentId);
    expect(updated.historyId).toBeDefined();

    const versions = await service.listVersions();
    expect(versions[0].id).toBe(updated.historyId);
    expect(versions[0].snapshotPersona).toContain('Legacy persona without backing document.');
  });

  it('lazily attaches a backing document via ensureBackingDocument without bumping version', async () => {
    const personaModel = new UserPersonaModel(db, userId);
    const { document: legacy } = await personaModel.upsertPersona({
      persona: 'Existing persona content.',
      tagline: 'Existing tagline',
    });

    const service = new PersonaDocumentService(db, userId);
    const first = await service.ensureBackingDocument();
    const second = await service.ensureBackingDocument();

    expect(first?.persona.version).toBe(legacy.version);
    expect(first?.backingDocument.id).toBeDefined();
    expect(second?.backingDocument.id).toBe(first?.backingDocument.id);
  });

  it('mirrors manual PageEditor updates from DocumentService back to user_memory_persona_documents', async () => {
    const personaService = new PersonaDocumentService(db, userId);
    const created = await personaService.savePersona({
      operationId: 'wfr_init',
      persona: 'Initial AI-written persona.',
      saveSource: 'llm_call',
      tagline: 'Initial',
    });

    const editedText = 'User-edited persona wording.';
    const editedEditorData = await buildPersonaEditorData(editedText);
    const documentService = new DocumentService(db, userId);

    await documentService.updateDocument(created.backingDocumentId, {
      content: editedText,
      editorData: editedEditorData,
      saveSource: 'manual',
      title: 'User Title',
    });

    const latest = await new UserPersonaModel(db, userId).getLatestPersonaDocument();
    expect(latest?.persona).toBe(editedText);
    expect(latest?.tagline).toBe('User Title');
    expect(latest?.version).toBe(2);

    const attribution = await personaService.getEditAttribution(latest!);
    expect(attribution.lastEditedByUser).toBe(true);
  });

  it('deletes the backing document and its history when deletePersona is called', async () => {
    const personaService = new PersonaDocumentService(db, userId);
    const v1 = await personaService.savePersona({
      persona: 'First version',
      saveSource: 'llm_call',
    });
    await personaService.savePersona({
      persona: 'Second version',
      saveSource: 'llm_call',
    });

    await new UserPersonaModel(db, userId).deletePersona();

    expect(await new UserPersonaModel(db, userId).getLatestPersonaDocument()).toBeUndefined();
    const remainingDocs = await db
      .select()
      .from(documents)
      .where(eq(documents.id, v1.backingDocumentId));
    expect(remainingDocs).toHaveLength(0);
    const remainingHistories = await db
      .select()
      .from(documentHistories)
      .where(eq(documentHistories.documentId, v1.backingDocumentId));
    expect(remainingHistories).toHaveLength(0);
  });

  it('ignores legacy user_memory_persona_document_histories rows and only preserves the latest persona', async () => {
    const personaModel = new UserPersonaModel(db, userId);
    const { diff: legacyHistory, document: legacy } = await personaModel.upsertPersona({
      editedBy: 'user',
      persona: 'Legacy latest persona',
      snapshot: 'Legacy latest persona',
      tagline: 'Legacy tagline',
    });
    expect(legacyHistory).toBeDefined();

    const service = new PersonaDocumentService(db, userId);
    expect(await service.listVersions()).toEqual([]);
    await expect(service.restoreVersion(legacyHistory!.id)).rejects.toThrow(
      'User persona version was not found',
    );
    expect((await service.getEditAttribution(legacy)).lastEditedByUser).toBe(false);

    // Latest persona is still preserved when attached to a backing document.
    const ensured = await service.ensureBackingDocument();
    expect(ensured?.backingDocument.content).toBe('Legacy latest persona');
  });
});
